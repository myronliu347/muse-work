import React, { useEffect, useRef } from "react";
import "../../styles/SlashCommandsPopup.css";

export interface SlashCommand {
  id: string;
  name: string;
  description: string;
}

interface SlashCommandsPopupProps {
  commands: SlashCommand[];
  isVisible: boolean;
  selectedIndex: number;
  onSelect: (command: SlashCommand) => void;
  onClose: () => void;
}

const SYSTEM_COMMANDS = [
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
  "file",
];

export const isSessionInstructionCommand = (name: string): boolean =>
  name !== "file" && SYSTEM_COMMANDS.includes(name);

const COMMAND_META: Record<
  string,
  { label: string; icon: string }
> = {
  compact: { label: "压缩", icon: "codicon-fold" },
  clear: { label: "清空", icon: "codicon-trash" },
  rewind: { label: "回滚", icon: "codicon-history" },
  mcp: { label: "MCP 服务器", icon: "codicon-plug" },
  status: { label: "会话状态", icon: "codicon-info" },
  workflows: { label: "工作流", icon: "codicon-type-hierarchy" },
  file: { label: "文件", icon: "codicon-file-add" },
  config: { label: "配置", icon: "codicon-settings-gear" },
  tasks: { label: "任务", icon: "codicon-checklist" },
  agents: { label: "代理", icon: "codicon-organization" },
  model: { label: "模型", icon: "codicon-database" },
};

interface CommandGroup {
  title: string;
  commands: SlashCommand[];
}

// Split the flat command list into fixed-order visual groups. The concatenated
// group order is the single source of truth for both rendering and keyboard
// navigation, so the highlighted item always matches its visual position.
export const groupSlashCommands = (
  commands: SlashCommand[],
): CommandGroup[] => {
  const addCommands: SlashCommand[] = [];
  const systemCommands: SlashCommand[] = [];
  const skillCommands: SlashCommand[] = [];

  commands.forEach((command) => {
    if (command.name === "file") {
      addCommands.push(command);
    } else if (SYSTEM_COMMANDS.includes(command.name)) {
      systemCommands.push(command);
    } else {
      skillCommands.push(command);
    }
  });

  return [
    { title: "添加", commands: addCommands },
    { title: "指令", commands: systemCommands },
    { title: "技能", commands: skillCommands },
  ];
};

// Flatten commands into display order (grouped). selectedIndex indexes into this.
export const orderSlashCommands = (commands: SlashCommand[]): SlashCommand[] =>
  groupSlashCommands(commands).flatMap((group) => group.commands);

export const SlashCommandsPopup: React.FC<SlashCommandsPopupProps> = ({
  commands,
  isVisible,
  selectedIndex,
  onSelect,
  onClose,
}) => {
  const popupRef = useRef<HTMLDivElement>(null);

  // Handle clicks outside to close popup
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        popupRef.current &&
        !popupRef.current.contains(event.target as Node)
      ) {
        onClose();
      }
    };

    if (isVisible) {
      document.addEventListener("mousedown", handleClickOutside);
      return () =>
        document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [isVisible, onClose]);

  // Handle keyboard navigation
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isVisible) return;

      switch (event.key) {
        case "Escape":
          event.preventDefault();
          onClose();
          break;
      }
    };

    if (isVisible) {
      document.addEventListener("keydown", handleKeyDown);
      return () => document.removeEventListener("keydown", handleKeyDown);
    }
  }, [isVisible, onClose]);

  // Auto-scroll selected item into view when navigation happens
  useEffect(() => {
    if (!popupRef.current) return;
    const selectedItem = popupRef.current.querySelector(
      ".slash-command-item.selected",
    );
    if (selectedItem) {
      selectedItem.scrollIntoView({ block: "nearest" });
    }
  }, [selectedIndex]);

  if (!isVisible) return null;

  const groups = groupSlashCommands(commands);
  let displayIndex = -1;

  return (
    <div
      ref={popupRef}
      className="slash-commands-popup"
      data-testid="slash-commands-popup"
    >
      {commands.length === 0 ? (
        <div className="slash-commands-empty">未找到可用命令</div>
      ) : (
        groups
          .filter((group) => group.commands.length > 0)
          .map((group) => (
            <div className="slash-group" key={group.title}>
              <div className="slash-group-title">{group.title}</div>
              <ul className="slash-commands-list">
                {group.commands.map((command) => {
                  displayIndex += 1;
                  const isSelected = displayIndex === selectedIndex;
                  const meta = COMMAND_META[command.name];
                  return (
                    <li
                      key={command.id}
                      className={`slash-command-item ${isSelected ? "selected" : ""}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onSelect(command);
                      }}
                      data-testid={`slash-command-${command.id}`}
                    >
                      {meta && (
                        <span
                          className={`codicon ${meta.icon} slash-command-icon`}
                          aria-hidden="true"
                        />
                      )}
                      <span className="slash-command-name">
                        {meta ? meta.label : command.name}
                      </span>
                      {meta && (
                        <span className="slash-command-token">
                          {command.name}
                        </span>
                      )}
                      {command.description && (
                        <span className="slash-command-description">
                          {command.description}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
      )}
    </div>
  );
};
