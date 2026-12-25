import { useEffect, useMemo, useState } from "react";
import type { MuseIssueQuestion } from "../../muse/apiClient";
import { IssueMarkdown } from "./IssueMarkdown";

const CUSTOM = "__custom__";

export interface IssueQuestionFormProps {
  question: MuseIssueQuestion;
  /** The previously submitted answer (stored while the Issue stays needs_you). */
  answer?: string;
  busy?: boolean;
  error?: string | null;
  /** Called with the chosen option text or the custom text. */
  onSubmit: (text: string) => void;
}

/** 单题单选：2~4 个推荐选项 + 自定义输入。 */
export function IssueQuestionForm({
  question,
  answer,
  busy = false,
  error,
  onSubmit,
}: IssueQuestionFormProps) {
  const options = useMemo(
    () => (Array.isArray(question.options) ? question.options : []),
    [question.options],
  );
  const [selected, setSelected] = useState<string>(options[0] ?? CUSTOM);
  const [custom, setCustom] = useState("");

  useEffect(() => {
    if (answer && options.includes(answer)) {
      setSelected(answer);
      setCustom("");
    } else if (answer) {
      setSelected(CUSTOM);
      setCustom(answer);
    }
  }, [answer, options]);

  const chosen = selected === CUSTOM ? custom.trim() : selected;
  const canSubmit = Boolean(chosen) && !busy;

  return (
    <section
      className="issue-section issue-question-card"
      data-testid="issue-question-form"
    >
      <div className="issue-question-kicker">需要你决定</div>
      <div className="issue-question-text">
        <IssueMarkdown text={question.text} />
      </div>
      <div className="issue-question-options" role="radiogroup" aria-label="推荐选项">
        {options.map((option) => (
          <label
            key={option}
            className={`issue-question-option${selected === option ? " is-selected" : ""}`}
          >
            <input
              type="radio"
              name="issue-question"
              value={option}
              checked={selected === option}
              onChange={() => setSelected(option)}
            />
            <span>{option}</span>
          </label>
        ))}
        <label
          className={`issue-question-option${selected === CUSTOM ? " is-selected" : ""}`}
        >
          <input
            type="radio"
            name="issue-question"
            value={CUSTOM}
            checked={selected === CUSTOM}
            onChange={() => setSelected(CUSTOM)}
          />
          <span>其他（自己输入）</span>
        </label>
      </div>
      <textarea
        className="issue-question-custom"
        data-testid="issue-question-custom"
        rows={2}
        value={custom}
        placeholder="也可以直接输入你的决定…"
        onFocus={() => setSelected(CUSTOM)}
        onChange={(event) => {
          setCustom(event.target.value);
          setSelected(CUSTOM);
        }}
      />
      {answer ? (
        <div className="issue-question-answered" data-testid="issue-question-answered">
          已提交：{answer}
        </div>
      ) : null}
      {error ? (
        <div className="issue-error" role="alert">
          {error}
        </div>
      ) : null}
      <div className="issue-question-actions">
        <button
          type="button"
          className="issue-btn issue-btn--primary"
          data-testid="issue-answer-submit"
          disabled={!canSubmit}
          onClick={() => {
            if (canSubmit) onSubmit(chosen);
          }}
        >
          {busy ? "提交中…" : "提交回答"}
        </button>
        <span className="issue-question-help">
          提交后助手或当前跟进方会看到这条回答
        </span>
      </div>
    </section>
  );
}

export default IssueQuestionForm;
