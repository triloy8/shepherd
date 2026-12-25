import { useId, useState } from "react";
import type { AsyncQuestion } from "../../../shared/protocol/requests";
import type { WebImage } from "../../../shared/protocol/web";
import type { ChatMessage } from "../chat-state";
import { Icon } from "./Icon";
import { Message } from "./Message";

export function formatAsyncQuestionReply(questions: readonly AsyncQuestion[], answers: readonly string[]): string {
  if (questions.length === 1) return (answers[0] ?? "").trim();
  return questions.map((question, index) => `${question.title}\n${(answers[index] ?? "").trim()}`).join("\n\n");
}

export function AsyncMessageCard({ message, images, answered, settled, replyDisabled, onReply }: {
  message: ChatMessage;
  images: readonly WebImage[];
  answered: boolean;
  settled: boolean;
  replyDisabled: boolean;
  onReply?: (text: string) => Promise<boolean>;
}) {
  const prefix = useId();
  const questions = message.questions;
  const [selected, setSelected] = useState<Record<number, string>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});
  const [sending, setSending] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  if (!questions?.length) {
    return <div className="rounded-2xl border border-line bg-panel/40 p-5" aria-label="Update while working">
      <div className="mb-3 flex items-center gap-2 text-xs font-medium text-muted"><Icon name="chat" />Update while working</div>
      <Message message={message} images={images} showAuthor={false} showCopy={settled} />
    </div>;
  }

  const closed = answered || submitted;
  const interactive = !closed && !!onReply;
  const choiceFor = (index: number) => Object.hasOwn(selected, index) ? selected[index]! : "";
  const customFor = (index: number) => Object.hasOwn(custom, index) ? custom[index]! : "";
  const answerFor = (index: number) => {
    const choice = choiceFor(index);
    return !choice || choice === "other" ? customFor(index).trim() : choice.slice(7).trim();
  };
  const complete = questions.every((_, index) => answerFor(index).length > 0);
  const busy = sending || replyDisabled;

  if (!interactive) {
    return <div className="rounded-2xl border border-line bg-panel/40 p-5" aria-label="Question asked while working">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted">
        <span className="flex items-center gap-2"><Icon name="chat" />Question asked while working</span>
        {closed && <span>Answered</span>}
      </div>
      <div className="mt-4 space-y-4">{questions.map((question, index) => <div key={index}>
        <p className="text-sm font-medium leading-6">{question.title}</p>
        {!!question.options?.length && <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
          {question.options.map((option, optionIndex) => <li key={optionIndex}>{option}</li>)}
        </ul>}
      </div>)}</div>
    </div>;
  }

  return <form className="approval-card" aria-label="Question from Shepherd" onSubmit={async event => {
    event.preventDefault();
    if (busy || !complete || !onReply) return;
    setSending(true);
    try {
      const ok = await onReply(formatAsyncQuestionReply(questions, questions.map((_, index) => answerFor(index))));
      if (ok) setSubmitted(true);
    } finally {
      setSending(false);
    }
  }}>
    <div className="flex items-center gap-2 text-sm font-medium text-accent"><Icon name="chat" />Shepherd has a question</div>
    <p className="mt-2 text-xs leading-5 text-muted">
      {settled ? "Asked while working. Choose an answer or write your own to reply." : "You can answer while Shepherd continues working."}
    </p>
    <div className="mt-5 space-y-6">{questions.map((question, index) => {
      const name = `${prefix}-${index}`;
      const hasOptions = !!question.options?.length;
      const showCustom = !hasOptions || choiceFor(index) === "other";
      return <fieldset key={index} disabled={busy}>
        <legend className="text-sm font-medium leading-6">{question.title}</legend>
        <div className="mt-3 space-y-2">
          {hasOptions && question.options!.map((option, optionIndex) => {
            const value = `option:${option}`;
            const checked = choiceFor(index) === value;
            return <label key={optionIndex} className={`flex cursor-pointer gap-3 rounded-xl border p-3 ${checked ? "border-accent bg-accent/10" : "border-line hover:bg-panel"}`}>
              <input className="mt-1 accent-accent" type="radio" name={name} value={option} checked={checked}
                onChange={() => setSelected(current => ({ ...current, [index]: value }))} />
              <span className="min-w-0 text-sm">{option}</span>
            </label>;
          })}
          {hasOptions && <label className={`flex cursor-pointer gap-3 rounded-xl border p-3 ${choiceFor(index) === "other" ? "border-accent bg-accent/10" : "border-line hover:bg-panel"}`}>
            <input className="accent-accent" type="radio" name={name} checked={choiceFor(index) === "other"}
              onChange={() => setSelected(current => ({ ...current, [index]: "other" }))} />
            <span className="text-sm">Write another answer</span>
          </label>}
          {showCustom && <div>
            <label className="mb-2 block text-xs text-muted" htmlFor={`${name}-text`}>Your answer</label>
            <textarea id={`${name}-text`} className="w-full resize-y rounded-xl border border-line bg-canvas p-3 text-sm" rows={2} maxLength={16000}
              value={customFor(index)} onChange={event => setCustom(current => ({ ...current, [index]: event.target.value }))} />
          </div>}
        </div>
      </fieldset>;
    })}</div>
    <div className="mt-5 flex flex-wrap gap-2">
      <button type="submit" className="button-primary" disabled={busy || !complete}>{sending ? "Sending…" : "Send reply"}</button>
    </div>
  </form>;
}
