import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  useMemo,
  useImperativeHandle,
  forwardRef,
  KeyboardEvent,
} from "react";
import {
  convertToMarkdown,
  filterMentionIssues,
  issueMentionToken,
  type MentionIssue,
} from "../../utils/messageUtils";
import { ContextTag } from "../shared/ContextTag";
import { Tooltip } from "../shared/Tooltip";
import {
  renderInEditorHost,
  unmountDisconnectedEditorHosts,
  unmountEditorHostsIn,
} from "../../utils/editorReactRoots";
import type {
  MessageInputProps,
  FileItem,
  SlashCommand,
  AttachedImage,
  PermissionMode,
} from "../../types";
import { FileSuggestionDropdown } from "../shared/FileSuggestionDropdown";
import {
  SlashCommandsPopup,
  isSessionInstructionCommand,
  orderSlashCommands,
} from "../dialogs/SlashCommandsPopup";
import { AttachedImages } from "../shared/AttachedImages";
import {
  dirFromRelativePath,
  fileSuggestionsRequestPayload,
  isFileMentionDropdownVisible,
  parentBrowsePath,
  resolveFileMentionKey,
} from "../../utils/fileMentionBrowse";
import {
  FILE_SELECTION_CLIPBOARD_MIME,
  FILE_TREE_DRAG_MIME,
  parseFileSelectionClipboard,
  parseFileTreeDrag,
} from "../../utils/filePanelDnD";
import { fileItemFromAbsolutePath, parseClipboardLocalFiles, clipboardHasLocalFiles } from "../../utils/localFileMention";
import {
  QueueSendIcon,
  PermModeAcceptIcon,
  PermModeBypassIcon,
} from "../shared/HeaderIcons";
import { MuseModelSelect } from "../shared/MuseModelSelect";
import { getHostCapabilities } from "../../muse/hostCapabilities";
import "../../styles/MessageInput.css";

interface AtMentionState {
  isActive: boolean;
  filterText: string;
  startPos: number;
  endPos: number;
}

interface SlashCommandState {
  isActive: boolean;
  filterText: string;
  startPos: number;
  endPos: number;
}

function readEditableText(el: HTMLElement | null, fallback: string): string {
  if (!el) return fallback;
  // jsdom leaves innerText undefined; an empty string is a real cleared input.
  if (typeof el.innerText === "string") return el.innerText;
  return el.textContent ?? fallback;
}

function writeEditableText(el: HTMLElement, text: string) {
  el.textContent = text;
  // Browsers implement innerText on the prototype. jsdom's is a getter only,
  // and assigning it throws — unless a test replaced it with a writable own property.
  const own = Object.getOwnPropertyDescriptor(el, "innerText");
  if (own?.writable || own?.set) el.innerText = text;
}

// Survives the composer unmounting when the sidebar leaves the session page.
// The desktop host never stores drafts, so this is the copy that comes back.
const sessionInputDrafts = new Map<string, string>();
const sessionImageDrafts = new Map<string, AttachedImage[]>();
/** Cap image drafts so abandoned sessions cannot pin multi-MB base64 forever. */
const SESSION_IMAGE_DRAFT_MAX = 3;

export function clearSessionInputDraftsForTests(): void {
  sessionInputDrafts.clear();
  sessionImageDrafts.clear();
}

function findTextOffset(
  container: Node,
  offset: number,
): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let acc = 0;
  let textNode = walker.nextNode() as Text | null;
  while (textNode) {
    const len = textNode.textContent?.length ?? 0;
    if (acc + len >= offset) {
      return { node: textNode, offset: offset - acc };
    }
    acc += len;
    textNode = walker.nextNode() as Text | null;
  }
  return null;
}

const permissionModeLabel = (m?: PermissionMode): string =>
  m === "bypassPermissions" ? "完全访问" : "默认权限";

const permissionModeIcon = (m?: PermissionMode): React.ReactNode => {
  if (m === "bypassPermissions") {
    return <PermModeBypassIcon className="permission-mode-icon" />;
  }
  return <PermModeAcceptIcon className="permission-mode-icon" />;
};

const permissionModeDescription = (m?: PermissionMode): string =>
  m === "bypassPermissions"
    ? "当前为完全访问，助手可在较少确认的情况下执行操作。请仅在信任当前任务时开启。"
    : "当前为默认权限，所有操作都会在安全沙箱约束内进行，超出范围会请求你的允许。";

const LOCAL_SLASH_COMMANDS: SlashCommand[] = [
  { id: "compact", name: "compact", description: "压缩以上对话内容" },
  { id: "clear", name: "clear", description: "清空当前会话" },
  { id: "rewind", name: "rewind", description: "回滚到历史检查点" },
  { id: "mcp", name: "mcp", description: "管理 MCP 服务器" },
  { id: "status", name: "status", description: "查看当前会话状态" },
  { id: "workflows", name: "workflows", description: "查看工作流" },
  { id: "file", name: "file", description: "添加文件" },
];

export interface MessageInputHandle {
  focus: () => void;
  appendText: (text: string) => void;
  /** Replace the current draft and focus, used by welcome prompt cards. */
  setText: (text: string) => void;
  /** Insert an @file chip for an absolute path. */
  insertFile: (absolutePath: string) => void;
  /** Insert a file:line-range chip at the caret. */
  insertSelection: (selection: {
    fileName: string;
    filePath: string;
    startLine: number;
    endLine: number;
  }) => void;
  loadQueuedEditContent: (text: string) => void;
}

export const MessageInput = forwardRef<MessageInputHandle, MessageInputProps>(
  (props, ref) => {
    const {
      onSendMessage,
      isStreaming,
      onAbortMessage,
      onSubmitQueuedEdit,
      editingQueuedId,
      onCancelQueuedEdit,
      shouldClearInput,
      onInputCleared,
      vscode,
      inputContent,
      sessionId,
      permissionMode,
      initialAttachedImages,
      workdirSelector,
      worktreeSelector,
      rewindPopup,
      modelPopup,
      disabled,
      placeholder,
      modelId,
      onModelChange,
      modelSelectApi,
      workdir,
      onOpenFile,
      mentionIssues,
      mentionIssuesOnly,
      onOpenIssue,
      hideSessionCommands = false,
      onPersistDraft,
    } = props;
    const onPersistDraftRef = useRef(onPersistDraft);
    onPersistDraftRef.current = onPersistDraft;
    const [message, setMessage] = useState("");

    const [permMenuOpen, setPermMenuOpen] = useState(false);
    const permMenuRef = useRef<HTMLDivElement>(null);

    const handlePermissionModeSelect = useCallback(
      (mode: PermissionMode) => {
        vscode.postMessage({
          command: "setPermissionMode",
          mode: mode,
        });
      },
      [vscode],
    );

    useEffect(() => {
      if (!permMenuOpen) return;
      const onMouseDown = (e: MouseEvent) => {
        if (
          permMenuRef.current &&
          !permMenuRef.current.contains(e.target as Node)
        ) {
          setPermMenuOpen(false);
        }
      };
      document.addEventListener("mousedown", onMouseDown);
      return () => document.removeEventListener("mousedown", onMouseDown);
    }, [permMenuOpen]);

    const [atMention, setAtMention] = useState<AtMentionState>({
      isActive: false,
      filterText: "",
      startPos: 0,
      endPos: 0,
    });
    const [slashCommand, setSlashCommand] = useState<SlashCommandState>({
      isActive: false,
      filterText: "",
      startPos: 0,
      endPos: 0,
    });
    const issueHits = useMemo(
      () =>
        atMention.isActive
          ? filterMentionIssues(mentionIssues ?? [], atMention.filterText)
          : [],
      [mentionIssues, atMention.isActive, atMention.filterText],
    );
    const [suggestions, setSuggestions] = useState<FileItem[]>([]);
    const [slashCommands, setSlashCommands] = useState<SlashCommand[]>([]);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [selectedSlashIndex, setSelectedSlashIndex] = useState(0);

    // Session commands live in the composer too, alongside SDK/skill commands.
    // A backend command with the same name loses to this local definition so
    // the palette keeps one consistent label/description.
    const localSlashCommands = useMemo(
      () => {
        const local = getHostCapabilities().nativeDialogs
          ? LOCAL_SLASH_COMMANDS
          : LOCAL_SLASH_COMMANDS.filter((command) => command.name !== "file");
        return hideSessionCommands
          ? local.filter((command) => command.name === "file")
          : local;
      },
      [hideSessionCommands],
    );
    const allSlashCommands = useMemo(() => {
      const localNames = new Set(localSlashCommands.map((c) => c.name));
      const merged = [
        ...localSlashCommands,
        ...slashCommands.filter((c) => !localNames.has(c.name)),
      ];
      return hideSessionCommands
        ? merged.filter((c) => !isSessionInstructionCommand(c.name))
        : merged;
    }, [localSlashCommands, slashCommands, hideSessionCommands]);

    // "/" 后继续输入时按命令 name 过滤（不重新请求，本地过滤）
    const filteredSlashCommands = useMemo(() => {
      const q = slashCommand.filterText.trim().toLowerCase();
      if (!q) return allSlashCommands;
      return allSlashCommands.filter((c) =>
        c.name.toLowerCase().includes(q),
      );
    }, [allSlashCommands, slashCommand.filterText]);

    // 过滤条件变化时重置选中项到第一个匹配
    useEffect(() => {
      setSelectedSlashIndex(0);
    }, [slashCommand.filterText]);
    const [isLoadingSuggestions, setIsLoadingSuggestions] = useState(false);
    const [browsePath, setBrowsePath] = useState("");
    const browsePathRef = useRef("");
    const [isComposing, setIsComposing] = useState(false);
    const [attachedImages, setAttachedImages] = useState<AttachedImage[]>(
      initialAttachedImages || [],
    );

    const textareaRef = useRef<HTMLDivElement>(null);
    const requestIdRef = useRef<string>("");
    const insertFileRef = useRef<(absolutePath: string) => void>(() => {});
    const insertSelectionRef = useRef<
      (selection: {
        fileName: string;
        filePath: string;
        startLine: number;
        endLine: number;
      }) => void
    >(() => {});
    const inputContentTimerRef = useRef<NodeJS.Timeout | null>(null);
    const selectionChangeTimerRef = useRef<NodeJS.Timeout | null>(null);
    const lastSelectionChangePosRef = useRef<number>(0);
    // While the command menu is opened from the + button, whatever is typed
    // after this offset filters the menu instead of being parsed as /command.
    const slashMenuAnchorRef = useRef<number | null>(null);

    // Expose focus method to parent component
    useImperativeHandle(ref, () => ({
      focus: () => {
        if (textareaRef.current) {
          textareaRef.current.focus();
        }
      },
      // Appends text at the end of the input, keeping any existing content
      // (including @file chips and images) intact. Used by the desktop preview
      // element picker to batch element comments before sending.
      appendText: (text: string) => {
        const div = textareaRef.current;
        if (!div || !text) return;
        if ((div.textContent ?? "").trim() === "") {
          div.replaceChildren();
        } else {
          div.appendChild(document.createElement("br"));
          div.appendChild(document.createElement("br"));
        }
        text.split("\n").forEach((line, i) => {
          if (i > 0) div.appendChild(document.createElement("br"));
          div.appendChild(document.createTextNode(line));
        });
        // jsdom lacks a real innerText, so fall back to textContent for the
        // state mirror (only its trim() emptiness check is consumed).
        const mirror = div.innerText ?? div.textContent ?? "";
        setMessage(mirror);
        messageRef.current = mirror;
        inputContentRef.current = mirror;
        saveDraft(sessionId, mirror);
        onPersistDraftRef.current?.({
          text: mirror,
          images: attachedImagesRef.current.slice(),
        });
        vscode.postMessage({
          command: "updateInputContent",
          sessionId,
          content: mirror,
        });
        div.focus();
        // Caret to the end so the user can keep typing seamlessly.
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(div);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      },
      setText: (text: string) => {
        const div = textareaRef.current;
        if (!div) return;
        div.replaceChildren();
        if (text) {
          text.split("\n").forEach((line, i) => {
            if (i > 0) div.appendChild(document.createElement("br"));
            div.appendChild(document.createTextNode(line));
          });
        }
        const mirror = div.innerText ?? div.textContent ?? "";
        setMessage(mirror);
        messageRef.current = mirror;
        inputContentRef.current = mirror;
        saveDraft(sessionId, mirror);
        onPersistDraftRef.current?.({
          text: mirror,
          images: attachedImagesRef.current.slice(),
        });
        vscode.postMessage({
          command: "updateInputContent",
          sessionId,
          content: mirror,
        });
        div.focus();
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(div);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      },
      insertFile: (absolutePath: string) => insertFileRef.current(absolutePath),
      insertSelection: (selection) => insertSelectionRef.current(selection),
      // Loads a queued message's content into the input for editing (chip + body).
      // Called via ref from ChatApp so it only affects this pane's input, not every
      // pane in a split-view layout (window.postMessage would be received by all panes).
      loadQueuedEditContent,
    }));

    // Auto-focus input on component mount
    useEffect(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
      }
    }, []);

    // Initialize message from inputContent prop
    // Use a ref to avoid re-running effect on every local message change
    const inputContentRef = useRef(inputContent);
    const prevSessionRef = useRef(sessionId);
    // Per-session unsent drafts. The host never implements updateInputContent
    // (desktop main process has no handler). The maps outlive this input, so
    // leaving for the assistant page and coming back restores what was typed.
    const attachedImagesRef = useRef(attachedImages);
    attachedImagesRef.current = attachedImages;
    const sessionIdRef = useRef(sessionId);
    sessionIdRef.current = sessionId;
    const saveDraft = useCallback((session: string | undefined, text: string) => {
      if (!session) return;
      if (text) sessionInputDrafts.set(session, text);
      else sessionInputDrafts.delete(session);
    }, []);
    const saveImageDraft = useCallback(
      (session: string | undefined, images: AttachedImage[]) => {
        if (!session) return;
        if (images.length > 0) {
          sessionImageDrafts.set(session, images);
          if (sessionImageDrafts.size > SESSION_IMAGE_DRAFT_MAX) {
            for (const key of sessionImageDrafts.keys()) {
              if (key === session) continue;
              sessionImageDrafts.delete(key);
              if (sessionImageDrafts.size <= SESSION_IMAGE_DRAFT_MAX) break;
            }
          }
        } else {
          sessionImageDrafts.delete(session);
        }
      },
      [],
    );
    // Mirror the latest local message so the session-switch flush can read it
    // without depending on `message` in the effect deps: a message dep would
    // re-run this effect after every keystroke/appendText and wipe the input
    // with the (stale) inputContent prop the host last pushed.
    const messageRef = useRef(message);
    messageRef.current = message;
    // inputContent is applied on session change below. A freshly mounted
    // input (session page coming back from the assistant) never sees that
    // change, so it also reads the draft saved when it last unmounted.
    useLayoutEffect(() => {
      const fromHost = inputContentRef.current;
      const saved = sessionId ? sessionInputDrafts.get(sessionId) : undefined;
      const initial = fromHost !== undefined ? fromHost : saved;
      const el = textareaRef.current;
      if (!initial || !el) return;
      // An untouched contentEditable can already contain a newline. That is
      // still empty, and must not block restoring a draft.
      if (readEditableText(el, "").replace(/\u00A0/g, " ").trim()) return;
      writeEditableText(el, initial);
      messageRef.current = initial;
      setMessage(initial);
    }, []);
    useEffect(() => {
      const prevSession = prevSessionRef.current;
      const sessionChanged = prevSession !== sessionId;
      prevSessionRef.current = sessionId;
      if (sessionChanged) {
        // A session switch is in flight. Cancel the pending debounce so the old
        // text can't land on the incoming session's draft, then flush the
        // outgoing session's draft — tagged with its sessionId so the host saves
        // it to the right conversation even if the pane has already switched.
        if (inputContentTimerRef.current) {
          clearTimeout(inputContentTimerRef.current);
          inputContentTimerRef.current = null;
        }
        const text = textareaRef.current?.innerText ?? messageRef.current;
        // Save unconditionally: an emptied input must also clear the stale
        // draft, otherwise switching back would resurrect deleted text.
        saveDraft(prevSession, text);
        saveImageDraft(prevSession, attachedImagesRef.current);
        if (text) {
          vscode.postMessage({
            command: "updateInputContent",
            sessionId: prevSession,
            content: text,
          });
        }
      }
      // Reset unconditionally on a session switch — the old and new drafts can
      // be equal, which the value-equality guard below can't distinguish.
      if (
        sessionChanged ||
        (inputContent !== undefined && inputContent !== inputContentRef.current)
      ) {
        // inputContent wins when the host pushes one (rewind prefill / draft
        // restore); otherwise fall back to the locally saved draft.
        const next =
          inputContent !== undefined
            ? inputContent
            : (sessionId ? (sessionInputDrafts.get(sessionId) ?? "") : "");
        inputContentRef.current = next;
        setMessage(next);
        if (textareaRef.current) {
          unmountEditorHostsIn(textareaRef.current);
          textareaRef.current.innerText = next;
          textareaRef.current.textContent = next;
        }
        if (inputContent !== undefined) saveDraft(sessionId, inputContent);
        if (sessionChanged) {
          setAttachedImages(
            sessionId ? (sessionImageDrafts.get(sessionId) ?? []) : [],
          );
        }
      }
    }, [inputContent, sessionId, vscode, saveDraft, saveImageDraft]);

    // Initialize attached images from initialAttachedImages prop
    useEffect(() => {
      if (initialAttachedImages !== undefined) {
        setAttachedImages(initialAttachedImages);
      }
    }, [initialAttachedImages]);

    // Close dropdown helper
    const closeDropdown = useCallback(() => {
      setAtMention({ isActive: false, filterText: "", startPos: 0, endPos: 0 });
      setSuggestions([]);
      setSelectedIndex(0);
      setIsLoadingSuggestions(false);
      browsePathRef.current = "";
      setBrowsePath("");
    }, []);

    const closeSlashCommandPopup = useCallback(() => {
      slashMenuAnchorRef.current = null;
      setSlashCommand({
        isActive: false,
        filterText: "",
        startPos: 0,
        endPos: 0,
      });
      setSlashCommands([]);
      setSelectedSlashIndex(0);
    }, []);

    // Load content for editing a queued message.
    // Per design (Figma 2196:1055): the input starts with a read-only inline chip
    // "编辑队列消息" (contentEditable=false, blue-teal text) followed by a space and
    // the editable message body. Deleting the chip exits edit mode; convertToMarkdown
    // skips the chip so the sent markdown is just the body.
    const loadQueuedEditContent = useCallback(
      (text: string) => {
        if (!textareaRef.current) return;

        // Reset the editor content, then build chip + space + body.
        unmountEditorHostsIn(textareaRef.current);
        textareaRef.current.innerHTML = "";

        const chip = document.createElement("span");
        chip.className = "queued-edit-chip";
        chip.contentEditable = "false";
        chip.setAttribute("data-queued-edit-chip", "true");
        chip.innerText = "编辑队列消息";
        textareaRef.current.appendChild(chip);

        // Space between chip and body.
        textareaRef.current.appendChild(document.createTextNode(" "));

        // Editable body.
        const bodyNode = document.createTextNode(text);
        textareaRef.current.appendChild(bodyNode);

        setMessage(textareaRef.current.innerText);
        saveDraft(sessionId, textareaRef.current.innerText);

        vscode.postMessage({
          command: "updateInputContent",
          content: textareaRef.current.innerText,
        });

        // Focus and move cursor to end of the body.
        textareaRef.current.focus();
        const range = document.createRange();
        const selection = window.getSelection();
        range.selectNodeContents(textareaRef.current);
        range.collapse(false);
        selection?.removeAllRanges();
        selection?.addRange(range);
      },
      [vscode, saveDraft],
    );

    // Detect @ mention in text
    const detectAtMention = useCallback(
      (text: string, cursorPos: number): AtMentionState => {
        // Find the last @ symbol before cursor position
        let atPos = -1;
        for (let i = cursorPos - 1; i >= 0; i--) {
          if (text[i] === "@") {
            atPos = i;
            break;
          }
          // Stop if we hit whitespace or newline
          if (text[i] === " " || text[i] === "\n") {
            break;
          }
        }

        if (atPos === -1) {
          return { isActive: false, filterText: "", startPos: 0, endPos: 0 };
        }

        // Check if @ is at start of line or preceded by whitespace
        const charBefore = text[atPos - 1];
        const isValidPosition = atPos === 0 || /\s/.test(charBefore);
        if (!isValidPosition) {
          return { isActive: false, filterText: "", startPos: 0, endPos: 0 };
        }

        // Extract filter text after @
        const afterAt = text.slice(atPos + 1, cursorPos);

        // Check if filter text contains invalid characters
        if (/\s/.test(afterAt)) {
          return { isActive: false, filterText: "", startPos: 0, endPos: 0 };
        }

        return {
          isActive: true,
          filterText: afterAt,
          startPos: atPos,
          endPos: cursorPos,
        };
      },
      [],
    );

    const detectSlashCommand = useCallback(
      (text: string, cursorPos: number): SlashCommandState => {
        let slashPos = -1;
        for (let i = cursorPos - 1; i >= 0; i--) {
          if (text[i] === "/") {
            slashPos = i;
            break;
          }
          if (text[i] === " " || text[i] === "\n") {
            break;
          }
        }

        if (slashPos === -1) {
          return { isActive: false, filterText: "", startPos: 0, endPos: 0 };
        }

        const isValidPosition =
          slashPos === 0 || /\s/.test(text[slashPos - 1] ?? "");
        if (!isValidPosition) {
          return { isActive: false, filterText: "", startPos: 0, endPos: 0 };
        }

        const afterSlash = text.slice(slashPos + 1, cursorPos);
        if (/\s/.test(afterSlash)) {
          return { isActive: false, filterText: "", startPos: 0, endPos: 0 };
        }

        return {
          isActive: true,
          filterText: afterSlash,
          startPos: slashPos,
          endPos: cursorPos,
        };
      },
      [],
    );

    const readLiveAtMention = useCallback((): AtMentionState | null => {
      if (!textareaRef.current) return null;

      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return null;

      const range = selection.getRangeAt(0);
      const preCaretRange = range.cloneRange();
      preCaretRange.selectNodeContents(textareaRef.current);
      preCaretRange.setEnd(range.endContainer, range.endOffset);

      const textBeforeCursor = preCaretRange.toString();
      return detectAtMention(textBeforeCursor, textBeforeCursor.length);
    }, [detectAtMention]);

    // Handle input clearing when requested by parent
    useEffect(() => {
      if (shouldClearInput) {
        setMessage("");
        saveDraft(sessionId, "");
        saveImageDraft(sessionId, []);
        // Clear persisted input content
        vscode.postMessage({
          command: "updateInputContent",
          sessionId,
          content: "",
        });
        setAttachedImages([]);
        closeDropdown();
        closeSlashCommandPopup();
        onInputCleared?.();
      }
    }, [shouldClearInput, onInputCleared, vscode, closeDropdown, closeSlashCommandPopup, sessionId, saveDraft, saveImageDraft]);

    const setBrowsePathBoth = useCallback((next: string) => {
      browsePathRef.current = next;
      setBrowsePath(next);
    }, []);

    // Request file suggestions from extension
    const requestFileSuggestions = useCallback(
      (filterText: string, dir?: string) => {
        if (mentionIssuesOnly) {
          // The assistant composer mentions issues only; asking the host for
          // files would surface them in the same dropdown.
          setSuggestions([]);
          setIsLoadingSuggestions(false);
          return;
        }
        const requestId = Date.now().toString();
        requestIdRef.current = requestId;
        setIsLoadingSuggestions(true);
        vscode.postMessage(
          fileSuggestionsRequestPayload(
            filterText,
            dir ?? browsePathRef.current,
            requestId,
            workdir,
          ),
        );
      },
      [vscode, workdir, mentionIssuesOnly],
    );

    const requestSlashCommands = useCallback(
      (filterText: string) => {
        vscode.postMessage({
          command: "requestSlashCommands",
          filterText,
        });
      },
      [vscode],
    );

    // The + button opens the same command palette as typing "/". It reads the
    // current caret as an anchor so a skill picked from the menu is inserted
    // there, and subsequent typing filters the palette.
    const openSlashCommandsFromButton = useCallback(() => {
      const input = textareaRef.current;
      if (!input) return;

      closeDropdown();

      let cursorPos = readEditableText(input, "").length;
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        if (input.contains(range.endContainer)) {
          const pre = range.cloneRange();
          pre.selectNodeContents(input);
          pre.setEnd(range.endContainer, range.endOffset);
          cursorPos = pre.toString().length;
        }
      }

      slashMenuAnchorRef.current = cursorPos;
      setSlashCommand({
        isActive: true,
        filterText: "",
        startPos: cursorPos,
        endPos: cursorPos,
      });
      setSelectedSlashIndex(0);
      requestSlashCommands("");

      input.focus();
      lastSelectionChangePosRef.current = cursorPos;

      // Keep typing at the anchor; focusing from a button otherwise lets the
      // browser place the caret somewhere else in the editor.
      const point = findTextOffset(input, cursorPos);
      const range = document.createRange();
      if (point) {
        range.setStart(point.node, point.offset);
      } else {
        range.selectNodeContents(input);
      }
      range.collapse(true);
      const nextSelection = window.getSelection();
      nextSelection?.removeAllRanges();
      nextSelection?.addRange(range);
    }, [closeDropdown, requestSlashCommands]);

    // A file chip opens the file in the right-hand file panel. The tab is
    // pinned so the next preview open cannot replace it. Older hosts without
    // the callback still get the previous openFile message.
    const openMentionFile = useCallback(
      (path: string, startLine?: number, endLine?: number) => {
        if (!path) return;
        if (onOpenFile) {
          onOpenFile(path, startLine, endLine, true);
          return;
        }
        vscode.postMessage({
          command: "openFile",
          path,
          ...(startLine !== undefined ? { startLine } : {}),
          ...(endLine !== undefined ? { endLine } : {}),
        });
      },
      [onOpenFile, vscode],
    );

    // Handle inserting selection tags into the input
    const insertSelectionTag = useCallback(
      (selection: {
        fileName: string;
        filePath: string;
        startLine: number;
        endLine: number;
        isEmpty?: boolean;
      }) => {
        if (!textareaRef.current || !selection || selection.isEmpty) return;

        const editor = textareaRef.current;
        editor.focus();

        const windowSelection = window.getSelection();
        if (!windowSelection) return;
        let range: Range | null = null;
        if (windowSelection.rangeCount > 0) {
          const current = windowSelection.getRangeAt(0);
          if (editor.contains(current.commonAncestorContainer)) range = current;
        }
        if (!range) {
          range = document.createRange();
          range.selectNodeContents(editor);
          range.collapse(false);
          windowSelection.removeAllRanges();
          windowSelection.addRange(range);
        }

        const fileName =
          selection.fileName.split(/[/\\]/).pop() || selection.fileName;
        const displayName = `${fileName} (${selection.startLine}-${selection.endLine})`;

        const tagSpan = document.createElement("span");
        tagSpan.className = "context-tag-container";
        tagSpan.contentEditable = "false";
        tagSpan.setAttribute("data-path", selection.filePath);
        tagSpan.setAttribute("data-name", fileName);
        tagSpan.setAttribute("data-start-line", String(selection.startLine));
        tagSpan.setAttribute("data-end-line", String(selection.endLine));
        tagSpan.setAttribute("data-is-selection", "true");
        tagSpan.innerText = `[Selection: ${selection.filePath}|${fileName}#${selection.startLine}-${selection.endLine}]`;

        renderInEditorHost(
          tagSpan,
          <ContextTag
            name={displayName}
            path={selection.filePath}
            kind="selection"
            onClick={() => {
              openMentionFile(
                selection.filePath,
                selection.startLine,
                selection.endLine,
              );
            }}
          />,
        );

        range.deleteContents();
        range.insertNode(tagSpan);
        range.setStartAfter(tagSpan);

        // Add space after the tag
        const space = document.createTextNode(" ");
        range.insertNode(space);
        range.setStartAfter(space);

        range.collapse(true);
        windowSelection.removeAllRanges();
        windowSelection.addRange(range);

        // Trigger input event to update message state
        const inputEvent = new Event("input", { bubbles: true });
        textareaRef.current?.dispatchEvent(inputEvent);
      },
      [openMentionFile],
    );

    // Listen for file suggestions response from extension
    useEffect(() => {
      const handleMessage = (event: MessageEvent) => {
        const data = event.data;

        if (data.command === "fileSuggestionsResponse") {
          if (mentionIssuesOnly) return;
          // Only process if this is the latest request
          if (data.requestId === requestIdRef.current) {
            setSuggestions(data.suggestions || []);
            setSelectedIndex(0);
            setIsLoadingSuggestions(false);
          }
        } else if (data.command === "fileSuggestionsError") {
          if (mentionIssuesOnly) return;
          if (data.requestId === requestIdRef.current) {
            setSuggestions([]);
            setIsLoadingSuggestions(false);
            console.error("File suggestions error:", data.error);
          }
        } else if (data.command === "slashCommandsResponse") {
          setSlashCommands(data.commands || []);
          setSelectedSlashIndex(0);
        } else if (data.command === "slashCommandsError") {
          setSlashCommands([]);
        } else if (data.command === "addSelectionToInput") {
          insertSelectionTag(data.selection);
        }
      };

      window.addEventListener("message", handleMessage);
      return () => window.removeEventListener("message", handleMessage);
    }, [insertSelectionTag, mentionIssuesOnly]);

    // Insert @file mention at the current caret (e.g. tree drag-drop).
    const insertFileMentionAtCursor = useCallback(
      (file: FileItem) => {
        if (!textareaRef.current) return;
        textareaRef.current.focus();
        const selection = window.getSelection();
        if (!selection) return;
        if (selection.rangeCount === 0) {
          const endRange = document.createRange();
          endRange.selectNodeContents(textareaRef.current);
          endRange.collapse(false);
          selection.removeAllRanges();
          selection.addRange(endRange);
        }
        const range = selection.getRangeAt(0);

        const tagSpan = document.createElement("span");
        tagSpan.className = "context-tag-container";
        tagSpan.contentEditable = "false";
        tagSpan.setAttribute("data-path", file.relativePath);
        tagSpan.setAttribute("data-name", file.name);
        tagSpan.setAttribute(
          "data-is-image",
          String(
            !file.isDirectory &&
              /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(file.name),
          ),
        );
        tagSpan.innerText = `[@file:${file.relativePath}]`;

        const isImage =
          !file.isDirectory &&
          /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(file.name);
        renderInEditorHost(
          tagSpan,
          <ContextTag
            name={file.name}
            path={file.relativePath}
            isImage={isImage}
            kind={file.isDirectory ? "folder" : isImage ? "image" : "file"}
            onClick={
              file.isDirectory ? undefined : () => openMentionFile(file.path)
            }
          />,
        );

        range.deleteContents();
        range.insertNode(tagSpan);
        range.setStartAfter(tagSpan);
        const space = document.createTextNode(" ");
        range.insertNode(space);
        range.setStartAfter(space);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);

        const inputEvent = new Event("input", { bubbles: true });
        textareaRef.current.dispatchEvent(inputEvent);
      },
      [openMentionFile],
    );

    insertFileRef.current = (absolutePath: string) => {
      if (!absolutePath) return;
      insertFileMentionAtCursor(fileItemFromAbsolutePath(absolutePath, workdir));
    };
    insertSelectionRef.current = insertSelectionTag;

    useEffect(() => {
      const handleMessage = (event: MessageEvent) => {
        const data = event.data;
        if (data?.command !== "desktopSelectFilesResult") return;
        const paths = Array.isArray(data.paths) ? data.paths : [];
        for (const p of paths) {
          if (typeof p !== "string" || !p) continue;
          insertFileMentionAtCursor(fileItemFromAbsolutePath(p, workdir));
        }
      };
      window.addEventListener("message", handleMessage);
      return () => window.removeEventListener("message", handleMessage);
    }, [insertFileMentionAtCursor, workdir]);

    const enterDirectory = useCallback(
      (file: FileItem) => {
        if (!file.isDirectory) return;
        const next = dirFromRelativePath(file.relativePath);
        setBrowsePathBoth(next);
        setSelectedIndex(0);
        requestFileSuggestions("", next);
      },
      [requestFileSuggestions, setBrowsePathBoth],
    );

    const goUpDirectory = useCallback(() => {
      const next = parentBrowsePath(browsePathRef.current);
      setBrowsePathBoth(next);
      setSelectedIndex(0);
      requestFileSuggestions("", next);
    }, [requestFileSuggestions, setBrowsePathBoth]);

    // Handle file selection
    const handleFileSelect = useCallback(
      (file: FileItem) => {
        if (!textareaRef.current) return;

        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return;

        const range = selection.getRangeAt(0);

        // Find the @ mention text node and replace it
        // This is a simplified implementation. In a real app, you'd want to be more precise.
        // For now, we'll just insert the tag at the current cursor position and remove the @mention text.

        // Remove the @mention text (from atMention.startPos to atMention.endPos)
        // Since we are in contenteditable, we need to find the text node.

        // Create the tag element
        const tagSpan = document.createElement("span");
        tagSpan.className = "context-tag-container"; // Wrapper for React component
        tagSpan.contentEditable = "false";
        tagSpan.setAttribute("data-path", file.relativePath);
        tagSpan.setAttribute("data-name", file.name);
        tagSpan.setAttribute(
          "data-is-image",
          String(
            !file.isDirectory &&
              /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(file.name),
          ),
        );
        tagSpan.innerText = `[@file:${file.relativePath}]`;

        // Render the React component into the span
        const isImage =
          !file.isDirectory &&
          /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(file.name);
        renderInEditorHost(
          tagSpan,
          <ContextTag
            name={file.name}
            path={file.relativePath}
            isImage={isImage}
            kind={file.isDirectory ? "folder" : isImage ? "image" : "file"}
            onClick={
              file.isDirectory ? undefined : () => openMentionFile(file.path)
            }
          />,
        );

        // Find the '@' and the filter text to delete it.
        const textNode = range.startContainer;
        if (textNode.nodeType === Node.TEXT_NODE) {
          const text = textNode.textContent || "";
          const lastAtIndex = text.lastIndexOf("@", range.startOffset - 1);

          if (lastAtIndex !== -1) {
            // Set range to cover the '@' and filter text
            range.setStart(textNode, lastAtIndex);
            range.deleteContents();

            // Insert the tag
            range.insertNode(tagSpan);

            // Insert a space after the tag
            const space = document.createTextNode(" ");
            range.setStartAfter(tagSpan);
            range.insertNode(space);

            // Move cursor after the space
            range.setStartAfter(space);
            range.setEndAfter(space);
            selection.removeAllRanges();
            selection.addRange(range);

            // Trigger input event to update message state
            const inputEvent = new Event("input", { bubbles: true });
            textareaRef.current?.dispatchEvent(inputEvent);
          }
        }

        closeDropdown();
      },
      [closeDropdown, openMentionFile],
    );

    const insertIssueMention = useCallback(
      (issue: MentionIssue) => {
        if (!textareaRef.current) return;
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return;
        const range = selection.getRangeAt(0);
        const title = issue.title;
        const tagSpan = document.createElement("span");
        tagSpan.className = "context-tag-container";
        tagSpan.contentEditable = "false";
        tagSpan.setAttribute("data-issue-id", issue.id);
        tagSpan.setAttribute("data-name", title);
        tagSpan.innerText = issueMentionToken(issue);
        renderInEditorHost(
          tagSpan,
          <ContextTag
            name={title || issue.id}
            path={issue.id}
            kind="issue"
            issueType={issue.type}
            tooltip={title || issue.id}
            onClick={
              onOpenIssue ? () => onOpenIssue(issue.id) : undefined
            }
          />,
        );
        const textNode = range.startContainer;
        if (textNode.nodeType === Node.TEXT_NODE) {
          const text = textNode.textContent || "";
          const lastAtIndex = text.lastIndexOf("@", range.startOffset - 1);
          if (lastAtIndex !== -1) {
            range.setStart(textNode, lastAtIndex);
            range.deleteContents();
            range.insertNode(tagSpan);
            const space = document.createTextNode(" ");
            range.setStartAfter(tagSpan);
            range.insertNode(space);
            range.setStartAfter(space);
            range.setEndAfter(space);
            selection.removeAllRanges();
            selection.addRange(range);
            textareaRef.current.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }
        closeDropdown();
      },
      [closeDropdown, onOpenIssue],
    );

    const handleSlashCommandSelect = useCallback(
      (command: SlashCommand) => {
        if (!textareaRef.current) return;

        if (command.name === "file") {
          unmountEditorHostsIn(textareaRef.current);
          textareaRef.current.innerHTML = "";
          lastSelectionChangePosRef.current = 0;
          setMessage("");
          saveDraft(sessionId, "");
          vscode.postMessage({ command: "updateInputContent", content: "" });
          closeSlashCommandPopup();
          vscode.postMessage({
            command: "desktopSelectFiles",
            ...(workdir ? { workdir } : {}),
          });
          return;
        }

        const localCommands = [
          "config",
          "mcp",
          "status",
          "tasks",
          "workflows",
          "agents",
          "clear",
          "compact",
          "rewind",
          "model",
        ];
        if (localCommands.includes(command.name)) {
          unmountEditorHostsIn(textareaRef.current);
          textareaRef.current.innerHTML = "";
          lastSelectionChangePosRef.current = 0;
          setMessage("");
          saveDraft(sessionId, "");
          vscode.postMessage({ command: "updateInputContent", content: "" });
          closeSlashCommandPopup();
          onSendMessage(`/${command.name}`);
          return;
        }

        textareaRef.current.focus();
        const start = findTextOffset(
          textareaRef.current,
          slashCommand.startPos,
        );
        const end = findTextOffset(textareaRef.current, slashCommand.endPos);
        if (start && end) {
          const range = document.createRange();
          range.setStart(start.node, start.offset);
          range.setEnd(end.node, end.offset);
          range.deleteContents();

          const commandText = `/${command.name} `;
          const newNode = document.createTextNode(commandText);
          range.insertNode(newNode);

          range.setStartAfter(newNode);
          range.collapse(true);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);

          const inputEvent = new Event("input", { bubbles: true });
          textareaRef.current.dispatchEvent(inputEvent);
        } else {
          // A +-opened palette can pick a skill while the editor is empty.
          // There is no text node to anchor a range to, so seed the editor
          // with the command text and put the caret after it.
          const commandText = `/${command.name} `;
          writeEditableText(textareaRef.current, commandText);
          const range = document.createRange();
          range.selectNodeContents(textareaRef.current);
          range.collapse(false);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          textareaRef.current.dispatchEvent(
            new Event("input", { bubbles: true }),
          );
        }

        closeSlashCommandPopup();
      },
      [
        closeSlashCommandPopup,
        onSendMessage,
        vscode,
        slashCommand,
        saveDraft,
        sessionId,
        workdir,
      ],
    );

    const handleSend = useCallback(() => {
      if (disabled) return;
      if (!textareaRef.current) return;

      const { markdown: rawMarkdown, images: extractedImages } =
        convertToMarkdown(textareaRef.current);
      const markdown = rawMarkdown.replace(/\u00A0/g, " ");
      const allImages = [...attachedImages, ...extractedImages];

      if (markdown.trim() || allImages.length > 0) {
        // Convert attached images to base64 format for SDK
        const images = allImages.map((img) => ({
          data: img.data, // This is already base64 data URL
          mediaType: img.mimeType,
        }));

        if (editingQueuedId) {
          // Editing a queued message: update the queue entry instead of sending to AI
          onSubmitQueuedEdit?.(
            editingQueuedId,
            markdown,
            images.length > 0 ? images : undefined,
          );
        } else {
          onSendMessage(markdown, images.length > 0 ? images : undefined);
        }

        // Clear contenteditable
        unmountEditorHostsIn(textareaRef.current);
        textareaRef.current.innerHTML = "";
        writeEditableText(textareaRef.current, "");
        lastSelectionChangePosRef.current = 0;
        setMessage("");
        messageRef.current = "";
        attachedImagesRef.current = [];
        saveDraft(sessionId, "");
        saveImageDraft(sessionId, []);
        onPersistDraftRef.current?.({ text: "", images: [] });
        // Clear persisted input content
        vscode.postMessage({
          command: "updateInputContent",
          content: "",
        });
        setAttachedImages([]);
        closeDropdown();
      }
    }, [
      disabled,
      isStreaming,
      attachedImages,
      onSendMessage,
      closeDropdown,
      vscode,
      editingQueuedId,
      onSubmitQueuedEdit,
      saveDraft,
      saveImageDraft,
      sessionId,
    ]);

    const handleKeyDown = useCallback(
      (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Tab" && event.shiftKey && !isComposing) {
          event.preventDefault();
          const modes: PermissionMode[] = [
            "acceptEdits",
            "bypassPermissions",
          ];
          const currentMode =
            permissionMode === "bypassPermissions"
              ? "bypassPermissions"
              : "acceptEdits";
          const currentIndex = modes.indexOf(currentMode);
          const nextMode = modes[(currentIndex + 1) % modes.length];
          vscode.postMessage({
            command: "setPermissionMode",
            mode: nextMode,
          });
          return;
        }

        if (slashCommand.isActive && filteredSlashCommands.length > 0) {
          const orderedCommands = orderSlashCommands(filteredSlashCommands);
          switch (event.key) {
            case "ArrowUp":
              event.preventDefault();
              setSelectedSlashIndex((prev: number) => Math.max(0, prev - 1));
              return;
            case "ArrowDown":
              event.preventDefault();
              setSelectedSlashIndex((prev: number) =>
                Math.min(orderedCommands.length - 1, prev + 1),
              );
              return;
            case "Tab":
            case "Enter":
              event.preventDefault();
              if (orderedCommands[selectedSlashIndex]) {
                handleSlashCommandSelect(orderedCommands[selectedSlashIndex]);
              }
              return;
            case "Escape":
              event.preventDefault();
              closeSlashCommandPopup();
              return;
          }
        }

        // Handle dropdown navigation from the live caret, not debounced state.
        const liveMention = readLiveAtMention();
        if (liveMention?.isActive) {
          const mentionRows = [
            ...issueHits.map(() => ({ isDirectory: false })),
            ...(mentionIssuesOnly ? [] : suggestions),
          ];
          const action = resolveFileMentionKey({
            key: event.key,
            filterText: liveMention.filterText,
            browsePath: liveMention.filterText ? "" : browsePathRef.current,
            suggestions: mentionRows,
            selectedIndex,
          });

          if (action) {
            event.preventDefault();
            switch (action.type) {
              case "move": {
                const maxIndex = mentionRows.length - 1;
                setSelectedIndex((prev: number) =>
                  Math.max(0, Math.min(maxIndex, prev + action.delta)),
                );
                break;
              }
              case "select":
                if (action.index < issueHits.length) {
                  insertIssueMention(issueHits[action.index]);
                } else if (suggestions[action.index - issueHits.length]) {
                  handleFileSelect(suggestions[action.index - issueHits.length]);
                }
                break;
              case "enterDir":
                if (suggestions[action.index - issueHits.length]) {
                  enterDirectory(suggestions[action.index - issueHits.length]);
                }
                break;
              case "goUp":
                goUpDirectory();
                break;
              case "close":
                if (isStreaming) {
                  onAbortMessage();
                }
                closeDropdown();
                break;
            }
            return;
          }
        } else if (atMention.isActive) {
          closeDropdown();
        }

        // Normal behavior for Enter key
        if (event.key === "Enter" && !event.shiftKey && !isComposing) {
          event.preventDefault();
          handleSend();
        }
      },
      [
        atMention.isActive,
        slashCommand.isActive,
        filteredSlashCommands,
        selectedSlashIndex,
        handleSlashCommandSelect,
        closeSlashCommandPopup,
        suggestions,
        issueHits,
        selectedIndex,
        handleFileSelect,
        insertIssueMention,
        closeDropdown,
        enterDirectory,
        goUpDirectory,
        handleSend,
        isComposing,
        permissionMode,
        vscode,
        isStreaming,
        onAbortMessage,
        readLiveAtMention,
      ],
    );

    // Handle cursor position changes - debounced to wait for user to stop moving cursor
    const handleSelectionChange = useCallback(() => {
      if (!textareaRef.current) return;

      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;

      const range = selection.getRangeAt(0);
      const preCaretRange = range.cloneRange();
      preCaretRange.selectNodeContents(textareaRef.current);
      preCaretRange.setEnd(range.endContainer, range.endOffset);

      const cursorPos = preCaretRange.toString().length;

      // Skip if cursor position hasn't changed (avoid redundant work)
      if (cursorPos === lastSelectionChangePosRef.current) {
        return;
      }
      lastSelectionChangePosRef.current = cursorPos;

      // Debounce: reset timer on each cursor change, only execute when user stops
      if (selectionChangeTimerRef.current) {
        clearTimeout(selectionChangeTimerRef.current);
      }

      selectionChangeTimerRef.current = setTimeout(() => {
        if (!textareaRef.current) return;

        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;

        const rng = sel.getRangeAt(0);
        const pre = rng.cloneRange();
        pre.selectNodeContents(textareaRef.current!);
        pre.setEnd(rng.endContainer, rng.endOffset);

        const textBeforeCursor = pre.toString();

        // Use textBeforeCursor for detection as it's more reliable for cursor position
        const mentionState = detectAtMention(
          textBeforeCursor,
          textBeforeCursor.length,
        );

        if (!mentionState.isActive) {
          closeDropdown();
          setSuggestions([]);
          setIsLoadingSuggestions(false);
        } else {
          setAtMention(mentionState);
          if (mentionIssuesOnly) {
            setSuggestions([]);
            setIsLoadingSuggestions(false);
          } else if (mentionState.filterText) {
            setBrowsePathBoth("");
            requestFileSuggestions(mentionState.filterText);
          } else {
            requestFileSuggestions("", browsePathRef.current);
          }
        }

        const slashCommandState = detectSlashCommand(
          textBeforeCursor,
          textBeforeCursor.length,
        );
        const manualAnchor = slashMenuAnchorRef.current;
        if (!slashCommandState.isActive && manualAnchor !== null) {
          // A +-opened palette filters on the text typed after its anchor.
          const filterText = textBeforeCursor.slice(manualAnchor);
          if (
            textBeforeCursor.length < manualAnchor ||
            /\s/.test(filterText)
          ) {
            slashMenuAnchorRef.current = null;
            closeSlashCommandPopup();
          } else {
            setSlashCommand({
              isActive: true,
              filterText,
              startPos: manualAnchor,
              endPos: textBeforeCursor.length,
            });
            requestSlashCommands(filterText);
          }
        } else if (!slashCommandState.isActive) {
          slashMenuAnchorRef.current = null;
          closeSlashCommandPopup();
        } else {
          slashMenuAnchorRef.current = null;
          setSlashCommand(slashCommandState);
          requestSlashCommands(slashCommandState.filterText);
        }
        selectionChangeTimerRef.current = null;
      }, 200);
    }, [
      detectAtMention,
      detectSlashCommand,
      closeDropdown,
      closeSlashCommandPopup,
      requestFileSuggestions,
      requestSlashCommands,
      setBrowsePathBoth,
      mentionIssuesOnly,
    ]);

    const handleInput = useCallback(
      (event: React.FormEvent<HTMLDivElement>) => {
        const target = event.currentTarget;
        // jsdom's innerText can be undefined; keep message a string.
        const newValue = target.innerText ?? target.textContent ?? "";

        setMessage(newValue);
        messageRef.current = newValue;
        onPersistDraftRef.current?.({
          text: newValue,
          images: attachedImagesRef.current.slice(),
        });

        // If we're editing a queued message and the read-only chip has been deleted
        // (e.g. via backspace), exit edit mode. The remaining body text is kept.
        if (editingQueuedId && !target.querySelector(".queued-edit-chip")) {
          onCancelQueuedEdit?.();
        }

        // Debounce sending updated content to extension for persistence. The
        // sessionId is captured at keystroke time so a save landing after the pane
        // switched sessions still routes to the conversation it was typed in.
        const draftSession = sessionId;
        if (inputContentTimerRef.current) {
          clearTimeout(inputContentTimerRef.current);
        }
        inputContentTimerRef.current = setTimeout(() => {
          saveDraft(draftSession, target.innerText);
          vscode.postMessage({
            command: "updateInputContent",
            sessionId: draftSession,
            content: target.innerText,
          });
          inputContentTimerRef.current = null;
        }, 150);

        // Debounced selection change detection (for @mention)
        handleSelectionChange();
      },
      [
        handleSelectionChange,
        vscode,
        editingQueuedId,
        onCancelQueuedEdit,
        sessionId,
        saveDraft,
      ],
    );

    // Handle IME composition events
    const handleCompositionStart = useCallback(() => {
      setIsComposing(true);
    }, []);

    const handleCompositionEnd = useCallback(() => {
      setIsComposing(false);
    }, []);

    // Image handling functions
    const createDataUrlFromBlob = useCallback((blob: Blob): Promise<string> => {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => {
          resolve(reader.result as string);
        };
        reader.readAsDataURL(blob);
      });
    }, []);

    const handleRemoveAttachedImage = useCallback((imageId: string) => {
      setAttachedImages((prev) => prev.filter((img) => img.id !== imageId));
    }, []);

    const handleImagePaste = useCallback(
      async (files: FileList) => {
        const imageFiles = Array.from(files).filter((file) =>
          file.type.startsWith("image/"),
        );

        for (const file of imageFiles) {
          try {
            const dataUrl = await createDataUrlFromBlob(file);
            const attached: AttachedImage = {
              id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
              data: dataUrl,
              mimeType: file.type || "image/png",
              filename: file.name || `pasted-image-${Date.now()}.png`,
              size: file.size,
            };
            setAttachedImages((prev) => [...prev, attached]);
          } catch (error) {
            console.error("Failed to process image:", error);
          }
        }
      },
      [createDataUrlFromBlob],
    );

    // Paste event handler
    const handlePaste = useCallback(
      (event: ClipboardEvent) => {
        const selectionRaw = event.clipboardData?.getData(
          FILE_SELECTION_CLIPBOARD_MIME,
        );
        if (selectionRaw) {
          const payload = parseFileSelectionClipboard(selectionRaw);
          if (payload) {
            event.preventDefault();
            insertSelectionTag({
              fileName: payload.fileName,
              filePath: payload.filePath,
              startLine: payload.startLine,
              endLine: payload.endLine,
            });
            return;
          }
        }

        const localFiles = parseClipboardLocalFiles(event.clipboardData);
        if (localFiles.length > 0) {
          event.preventDefault();
          const imageFiles: File[] = [];
          for (const entry of localFiles) {
            if (entry.isImage) {
              if (entry.file) imageFiles.push(entry.file);
              continue;
            }
            insertFileMentionAtCursor(
              fileItemFromAbsolutePath(entry.absolutePath, workdir),
            );
          }
          if (imageFiles.length > 0) {
            const fileList = new DataTransfer();
            imageFiles.forEach((f) => fileList.items.add(f));
            void handleImagePaste(fileList.files);
          }
          return;
        }

        // Electron 32+ without museGetPathForFile (or pathless Files): default
        // paste inserts a ghost file icon into contenteditable — block it.
        if (clipboardHasLocalFiles(event.clipboardData)) {
          event.preventDefault();
          const items = event.clipboardData?.items;
          if (items) {
            const imageFiles: File[] = [];
            for (let i = 0; i < items.length; i++) {
              const item = items[i];
              if (item.type.startsWith("image/")) {
                const file = item.getAsFile();
                if (file) imageFiles.push(file);
              }
            }
            if (imageFiles.length > 0) {
              const fileList = new DataTransfer();
              imageFiles.forEach((f) => fileList.items.add(f));
              void handleImagePaste(fileList.files);
            }
          }
          return;
        }

        const items = event.clipboardData?.items;
        if (!items) return;

        const files: File[] = [];
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) files.push(file);
          }
        }

        if (files.length > 0) {
          event.preventDefault();
          const fileList = new DataTransfer();
          files.forEach((file) => fileList.items.add(file));
          handleImagePaste(fileList.files);
        } else {
          // Handle text paste to avoid rich text styles
          const text = event.clipboardData?.getData("text/plain");
          if (text) {
            event.preventDefault();

            // Fallback to manual insertion as execCommand('insertText') is unreliable in some environments
            const selection = window.getSelection();
            if (selection && selection.rangeCount > 0) {
              const range = selection.getRangeAt(0);
              range.deleteContents();

              const textNode = document.createTextNode(text);
              range.insertNode(textNode);

              // Move cursor to the end of inserted text
              range.setStartAfter(textNode);
              range.setEndAfter(textNode);
              selection.removeAllRanges();
              selection.addRange(range);

              // Trigger input event manually to update React state
              const inputEvent = new Event("input", { bubbles: true });
              textareaRef.current?.dispatchEvent(inputEvent);
            }
          }
        }
      },
      [
        handleImagePaste,
        insertSelectionTag,
        insertFileMentionAtCursor,
        workdir,
      ],
    );

    const handleDragOver = useCallback((e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(FILE_TREE_DRAG_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }, []);

    const handleDrop = useCallback(
      (e: React.DragEvent) => {
        const raw = e.dataTransfer.getData(FILE_TREE_DRAG_MIME);
        if (!raw) return;
        const payload = parseFileTreeDrag(raw);
        if (!payload) return;
        e.preventDefault();
        e.stopPropagation();
        insertFileMentionAtCursor({
          path: payload.path,
          relativePath: payload.relativePath,
          name: payload.name,
          extension: payload.isDirectory
            ? ""
            : (payload.name.match(/\.([^.]+)$/)?.[1] ?? ""),
          icon: payload.isDirectory ? "codicon-folder" : "codicon-file",
          isDirectory: payload.isDirectory,
        });
      },
      [insertFileMentionAtCursor],
    );

    // Add event listeners for paste only
    useEffect(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;

      const pasteHandler = (e: ClipboardEvent) => handlePaste(e);

      textarea.addEventListener("paste", pasteHandler);

      return () => {
        textarea.removeEventListener("paste", pasteHandler);
      };
    }, [handlePaste]);

    useEffect(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      const observer = new MutationObserver(() => {
        unmountDisconnectedEditorHosts();
      });
      observer.observe(textarea, { childList: true, subtree: true });
      return () => {
        observer.disconnect();
        unmountEditorHostsIn(textarea);
      };
    }, []);

    // Cleanup timers on unmount. Flush the draft first: the debounced save is
    // still pending when the sidebar unmounts this input, and clearing the
    // timer would otherwise drop the text.
    useEffect(() => {
      return () => {
        if (inputContentTimerRef.current) {
          clearTimeout(inputContentTimerRef.current);
          inputContentTimerRef.current = null;
        }
        if (selectionChangeTimerRef.current) {
          clearTimeout(selectionChangeTimerRef.current);
        }
        const text = readEditableText(textareaRef.current, messageRef.current);
        const images = attachedImagesRef.current.slice();
        saveDraft(sessionIdRef.current, text);
        saveImageDraft(sessionIdRef.current, images);
        onPersistDraftRef.current?.({ text, images });
      };
    }, [saveDraft, saveImageDraft]);

    return (
      <div className="input-container" data-testid="input-container">
        <div className="input-wrapper">
          {workdirSelector ? (
            <div className="input-topbar" data-testid="input-workdir-row">
              {workdirSelector}
              <div className="permission-mode-container" ref={permMenuRef}>
                <button
                  type="button"
                  className={`permission-mode-select mode-${permissionMode || "acceptEdits"}`}
                  aria-label="权限模式"
                  aria-haspopup="dialog"
                  aria-expanded={permMenuOpen}
                  disabled={disabled}
                  onClick={() => setPermMenuOpen((o) => !o)}
                  data-testid="permission-mode-select"
                >
                  {permissionModeIcon(permissionMode)}
                  <span className="permission-mode-label">
                    {permissionModeLabel(permissionMode)}
                  </span>
                  <i
                    className={`codicon codicon-chevron-${permMenuOpen ? "up" : "down"} permission-mode-caret`}
                  />
                </button>
                {permMenuOpen && (
                  <div
                    className="permission-mode-panel"
                    role="dialog"
                    aria-label="权限设置"
                    data-testid="permission-mode-panel"
                  >
                    <p className="permission-mode-desc">
                      {permissionModeDescription(permissionMode)}
                    </p>
                    <label className="permission-mode-toggle-row">
                      <span>允许完全访问</span>
                      <span className="permission-mode-switch">
                        <input
                          type="checkbox"
                          data-testid="permission-full-access-toggle"
                          checked={permissionMode === "bypassPermissions"}
                          disabled={disabled}
                          onChange={(e) =>
                            handlePermissionModeSelect(
                              e.target.checked
                                ? "bypassPermissions"
                                : "acceptEdits",
                            )
                          }
                        />
                        <span className="permission-mode-switch-slider" />
                      </span>
                    </label>
                  </div>
                )}
              </div>
              {worktreeSelector}
            </div>
          ) : null}
          <div className="input-sender">
            <div className="input-content">
            <AttachedImages
              images={attachedImages}
              onRemove={handleRemoveAttachedImage}
            />
            {/* ContentEditable - full width */}
            <div
              ref={textareaRef}
              id="messageInput"
              className="message-input content-editable-input"
              contentEditable={!disabled}
              onInput={handleInput}
              onKeyDown={handleKeyDown}
              onSelect={handleSelectionChange}
              onClick={handleSelectionChange}
              onCompositionStart={handleCompositionStart}
              onCompositionEnd={handleCompositionEnd}
              onDragOver={handleDragOver}
              onDrop={handleDrop}
              data-testid="message-input"
              data-placeholder={
                placeholder ??
                (mentionIssuesOnly
                  ? "@提及 Issue，粘贴图片，Enter发送..."
                  : mentionIssues
                    ? "@提及 Issue 或文件，粘贴图片，Enter发送..."
                    : "@提及文件，粘贴图片，Enter发送...")
              }
            />

            <div className="input-buttons-row">
              {getHostCapabilities().nativeDialogs ? (
                <Tooltip text="快捷指令" position="top">
                  <button
                    type="button"
                    className="toolbar-icon-button"
                    data-testid="add-local-file-btn"
                    aria-label="快捷指令"
                    disabled={disabled}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={openSlashCommandsFromButton}
                  >
                    <i className="codicon codicon-add" />
                  </button>
                </Tooltip>
              ) : null}
              <div className="button-spacer" />
              {onModelChange && (
                <div
                  className="input-model-select"
                  data-testid="input-model-select"
                >
                  <MuseModelSelect
                    api={modelSelectApi}
                    modelId={modelId}
                    onModelChange={onModelChange}
                    triggerVariant="ghost"
                  />
                </div>
              )}

              {isStreaming ? (
                <Tooltip text="停止" position="top">
                  <button
                    className="abort-button ai-abort-btn"
                    id="abortButton"
                    onClick={onAbortMessage}
                    data-testid="abort-btn"
                    aria-label="停止"
                  >
                    <span className="abort-glyph" />
                  </button>
                </Tooltip>
              ) : (
                <Tooltip text="发送" position="top">
                  <button
                    id="sendButton"
                    className="send-button ai-send-btn"
                    onClick={handleSend}
                    disabled={
                      disabled ||
                      (!(message ?? "").trim() && attachedImages.length === 0)
                    }
                    data-testid="send-btn"
                    aria-label="发送"
                  >
                    <QueueSendIcon className="ai-send-icon" />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>

            {/* File Suggestion Dropdown */}
            <FileSuggestionDropdown
            suggestions={suggestions}
            isVisible={isFileMentionDropdownVisible({
              isActive: atMention.isActive,
            })}
            selectedIndex={selectedIndex}
            onSelect={handleFileSelect}
            onClose={closeDropdown}
            filterText={atMention.filterText}
            issues={issueHits}
            onSelectIssue={insertIssueMention}
            issuesOnly={mentionIssuesOnly}
            isLoading={isLoadingSuggestions}
            browsePath={browsePath}
            onEnterDirectory={enterDirectory}
            onBrowseTo={(path) => {
              setBrowsePathBoth(path);
              setSelectedIndex(0);
              requestFileSuggestions("", path);
            }}
          />

            <SlashCommandsPopup
              commands={filteredSlashCommands}
              isVisible={
                slashCommand.isActive && filteredSlashCommands.length > 0
              }
              selectedIndex={selectedSlashIndex}
              onSelect={handleSlashCommandSelect}
              onClose={closeSlashCommandPopup}
            />
          </div>

          {/* /rewind 检查点弹窗，与历史记录弹窗共用 .input-wrapper 定位上下文 */}
          {rewindPopup}

          {/* /model 模型选择弹窗，与 rewind 弹窗共用 .input-wrapper 定位上下文 */}
          {modelPopup}
        </div>
      </div>
    );
  },
);
MessageInput.displayName = "MessageInput";
