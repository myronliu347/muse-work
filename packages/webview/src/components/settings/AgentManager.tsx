import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Switch, Text } from "@radix-ui/themes";
import { MuseApiClient } from "../../muse/apiClient";
import { resolveMuseServerUrl } from "../../muse/hostBridge";
import { useScenarioModelsStore } from "../../stores/scenarioModelsStore";
import { MuseModelSelect } from "../shared/MuseModelSelect";
import { displayHomeInText } from "../../utils/filePathDisplay";
import "../../styles/AgentManager.css";

const SCENARIO_LABELS: Array<{
  key: "session" | "issue-plan" | "issue-exec" | "assistant";
  label: string;
}> = [
  { key: "session", label: "普通会话" },
  { key: "issue-plan", label: "Issue 规划" },
  { key: "issue-exec", label: "Issue 执行" },
  { key: "assistant", label: "AI 助手" },
];

export interface AgentManagerHandle {
  save: () => Promise<boolean>;
}

export const AgentManager = forwardRef<
  AgentManagerHandle,
  { api?: MuseApiClient }
>(function AgentManager(props, ref) {
  const client = useMemo(
    () =>
      props.api ??
      new MuseApiClient({
        baseUrl: resolveMuseServerUrl(),
      }),
    [props.api],
  );
  const [models, setModels] = useState<
    Partial<Record<(typeof SCENARIO_LABELS)[number]["key"], string>>
  >({});
  const [repl, setRepl] = useState<
    Partial<Record<(typeof SCENARIO_LABELS)[number]["key"], boolean>>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const aliveRef = useRef(true);

  const reload = useCallback(async () => {
    try {
      const res = await client.getScenarioModels();
      if (!aliveRef.current) return;
      setModels(res.models);
      setRepl(res.repl ?? {});
      setLoadError(null);
    } catch (err) {
      if (!aliveRef.current) return;
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, [client]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const save = useCallback(async (): Promise<boolean> => {
    setError(null);
    for (const s of SCENARIO_LABELS) {
      if (!models[s.key]?.trim()) {
        setError(`${s.label} 须选择默认模型`);
        return false;
      }
    }
    try {
      const res = await client.putScenarioModels({
        version: 1,
        models: {
          session: models.session!,
          "issue-plan": models["issue-plan"]!,
          "issue-exec": models["issue-exec"]!,
          assistant: models.assistant!,
        },
        repl: {
          session: repl.session ?? true,
          "issue-plan": repl["issue-plan"] ?? true,
          "issue-exec": repl["issue-exec"] ?? true,
          assistant: false,
        },
      });
      setModels(res.models);
      setRepl(res.repl ?? {});
      void useScenarioModelsStore.getState().refresh();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, [client, models, repl]);

  useImperativeHandle(ref, () => ({ save }), [save]);

  if (loadError) {
    return (
      <div className="agent-manager-error">{displayHomeInText(loadError)}</div>
    );
  }

  return (
    <div className="agent-manager" data-testid="agent-manager">
      <div className="agent-manager-section">
        <div className="agent-manager-header">
          <h4>场景默认模型</h4>
        </div>
        <Text as="p" size="2" color="gray" mb="3">
          为不同使用场景指定默认模型。普通会话和 Issue 仍可在输入框单独切换；AI 助手用这里的模型。
        </Text>
        <div className="agent-manager-scenarios">
          {SCENARIO_LABELS.map((s) => (
            <div key={s.key} className="agent-manager-scenario-row">
              <span className="agent-manager-scenario-label">{s.label}</span>
              <MuseModelSelect
                api={client}
                modelId={models[s.key] || undefined}
                onModelChange={(modelId) =>
                  setModels((prev) => ({ ...prev, [s.key]: modelId }))
                }
                triggerVariant="surface"
                testId={`scenario-model-${s.key}`}
              />
              <div className="agent-manager-scenario-repl">
                <Switch
                  size="1"
                  data-testid={`scenario-repl-${s.key}`}
                  checked={s.key === "assistant" ? false : (repl[s.key] ?? true)}
                  disabled={s.key === "assistant"}
                  onCheckedChange={(checked) =>
                    setRepl((prev) => ({ ...prev, [s.key]: checked }))
                  }
                  aria-label={`${s.label}：启用代码模式`}
                />
                <span>{s.key === "assistant" ? "暂不可用" : "启用代码模式"}</span>
              </div>
            </div>
          ))}
        </div>
        {error && (
          <div className="agent-manager-error">{displayHomeInText(error)}</div>
        )}
      </div>
    </div>
  );
});

export default AgentManager;
