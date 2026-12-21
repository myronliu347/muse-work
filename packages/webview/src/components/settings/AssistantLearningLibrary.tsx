import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { Badge, Button } from "@radix-ui/themes";
import { marked } from "marked";
import DOMPurify from "dompurify";
import type { MuseApiClient } from "../../muse/apiClient";
import { MarkdownView } from "../message/MarkdownView";
import { displayHomeInText } from "../../utils/filePathDisplay";

type Tab = "memory" | "rules" | "skills";

type Library = Awaited<ReturnType<MuseApiClient["getMemoryDreamLearning"]>>;

type Item = {
  id: string;
  title: string;
  description: string;
  type?: string;
  content: string;
};

const TYPE_LABEL: Record<string, string> = {
  user: "用户",
  feedback: "反馈",
  project: "项目",
  reference: "参考",
};

function parseFrontmatter(content: string): {
  data: Record<string, string>;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) return { data: {}, body: content.trim() };
  const data: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!pair) continue;
    data[pair[1]] = pair[2].replace(/^["']|["']$/g, "").trim();
  }
  return { data, body: content.slice(match[0].length).trim() };
}

function toHtml(content: string): string {
  const raw = marked.parse(content, { gfm: true, breaks: true });
  return DOMPurify.sanitize(typeof raw === "string" ? raw : "");
}

function humanize(name: string): string {
  return name
    .replace(/\.md$/i, "")
    .split(/[_-]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** `MEMORY.md` is the memory index; it leads the library list. */
function isMemoryIndex(name: string): boolean {
  return name.toLowerCase() === "memory.md";
}

/** Last path segment of a markdown href, ignoring query and fragment. */
function linkFileName(href: string): string | null {
  const raw = href.split(/[?#]/)[0].replace(/\\/g, "/");
  if (!raw) return null;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Keep the raw href when it is not valid percent-encoding.
  }
  const name = decoded.split("/").pop();
  return name || null;
}

function openExternal(url: string): void {
  // The desktop shell turns this into shell.openExternal via
  // setWindowOpenHandler; an in-place location change would blank the app.
  window.open(url, "_blank", "noopener,noreferrer");
}

export function AssistantLearningLibrary({ api }: { api: MuseApiClient }) {
  const [tab, setTab] = useState<Tab>("memory");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<Library | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.getMemoryDreamLearning();
      setData(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const items = useMemo<Item[]>(() => {
    if (!data) return [];
    if (tab === "memory") {
      return [...data.memory]
        .sort(
          (a, b) =>
            Number(isMemoryIndex(b.name)) - Number(isMemoryIndex(a.name)) ||
            a.name.localeCompare(b.name),
        )
        .map((item) => {
          const fm = parseFrontmatter(item.content);
          const index = isMemoryIndex(item.name);
          return {
            id: item.name,
            title: fm.data.name || (index ? "记忆索引" : humanize(item.name)),
            description:
              fm.data.description || (index ? "全部记忆条目的索引" : ""),
            type: fm.data.type,
            content: fm.body,
          };
        });
    }
    if (tab === "rules") {
      return data.rules.map((item) => {
        const fm = parseFrontmatter(item.content);
        return {
          id: item.name,
          title: fm.data.name || humanize(item.name),
          description: fm.data.description || item.description,
          type: "rule",
          content: fm.body,
        };
      });
    }
    return data.skills.map((item) => {
      const fm = parseFrontmatter(item.content);
      return {
        id: item.name,
        title: fm.data.name || humanize(item.name),
        description: fm.data.description || item.description,
        type: "skill",
        content: fm.body,
      };
    });
  }, [data, tab]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q),
    );
  }, [items, query]);

  const active = filtered.find((item) => item.id === selected) ?? filtered[0];

  const counts = {
    memory: data?.memory.length ?? 0,
    rules: data?.rules.length ?? 0,
    skills: data?.skills.length ?? 0,
  };

  const changeTab = (next: Tab) => {
    setTab(next);
    setSelected(null);
  };

  /**
   * Memory indexes link to sibling files (`feedback_x.md`). Follow those links
   * inside the library instead of letting the browser navigate away.
   */
  const followLibraryLink = (name: string): boolean => {
    if (!data) return false;
    const groups: Array<[Tab, Array<{ name: string }>]> = [
      ["memory", data.memory],
      ["rules", data.rules],
      ["skills", data.skills],
    ];
    for (const [nextTab, entries] of groups) {
      const match = entries.find(
        (entry) => entry.name === name || `${entry.name}.md` === name,
      );
      if (!match) continue;
      setTab(nextTab);
      setSelected(match.name);
      setQuery("");
      return true;
    }
    return false;
  };

  const handlePreviewClick = (event: MouseEvent) => {
    const anchor = (event.target as Element | null)?.closest?.("a");
    const href = anchor?.getAttribute("href")?.trim();
    if (!href || href.startsWith("#")) return;
    event.preventDefault();
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      if (/^https?:/i.test(href)) openExternal(href);
      return;
    }
    const name = linkFileName(href);
    if (name) followLibraryLink(name);
  };

  return (
    <section
      className="md-card md-library-panel"
      data-testid="assistant-learning-library"
    >
      <div className="md-library-panel-head">
        <div className="md-library-panel-title">
          <div className="md-toggle-title">当前助手知识库</div>
          <div className="md-target-hint">
            记忆、规则和技能，来自最近的整理
          </div>
        </div>
        <div className="md-library-panel-tools">
          <div className="md-library-tabs">
            {(
              [
                ["memory", "记忆", counts.memory],
                ["rules", "规则", counts.rules],
                ["skills", "技能", counts.skills],
              ] as const
            ).map(([value, label, count]) => (
              <button
                key={value}
                type="button"
                className={`md-library-tab${tab === value ? " is-active" : ""}`}
                onClick={() => changeTab(value)}
              >
                {label}
                <span>{count}</span>
              </button>
            ))}
          </div>
          <input
            className="md-library-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索记忆、规则、技能"
            aria-label="搜索知识库"
          />
          <Button
            size="1"
            variant="soft"
            disabled={loading}
            onClick={() => void load()}
          >
            刷新
          </Button>
        </div>
      </div>

      {error ? <p className="md-error">{displayHomeInText(error)}</p> : null}

      {loading && !data ? (
        <p className="md-empty">读取中…</p>
      ) : filtered.length === 0 ? (
        <p className="md-empty">
          {query.trim() ? "没有匹配的内容。" : "还没有内容。"}
        </p>
      ) : (
        <div className="md-library-body">
          <div className="md-library-list">
            {filtered.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`md-library-item${item.id === active?.id ? " is-active" : ""}`}
                onClick={() => setSelected(item.id)}
              >
                <span className="md-library-name">{item.title}</span>
                {item.description ? (
                  <span className="md-library-desc">{item.description}</span>
                ) : null}
              </button>
            ))}
          </div>
          <div className="md-library-preview">
            {active ? (
              <>
                <div className="md-library-preview-head">
                  <span>{active.title}</span>
                  {active.type ? (
                    <Badge size="1" variant="soft" color="gray">
                      {TYPE_LABEL[active.type] ?? active.type}
                    </Badge>
                  ) : null}
                </div>
                {active.description ? (
                  <p className="md-library-preview-desc">
                    {active.description}
                  </p>
                ) : null}
                <MarkdownView
                  className="md-library-markdown"
                  html={toHtml(active.content)}
                  onClick={handlePreviewClick}
                />
              </>
            ) : (
              <p className="md-empty">选一项查看预览。</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
