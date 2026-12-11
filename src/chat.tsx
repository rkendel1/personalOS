/**
 * The conversation. Messages are FeltDB records, so a reply appears through the live query the
 * moment its mutation commits; there is no client-side copy to drift from the truth.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useAction, useMutation, useOwnActions, useQuery, useQueryState } from "@feltdb/feltkit/react";
import type { OwnAction } from "@feltdb/feltkit/client";
import { api } from "../feltkit/_generated/api";
import { ago, dayLabel, Evidence, Icon, Markdown, StatusBadge, timeLabel, type Action } from "./ui";

type Proposal = { taskId: string; actionId: string; capability: string; effect: string; state: string; input: Record<string, unknown> };

/** What a proposal would do, in words. */
function describe(p: Proposal): { title: string; detail?: string } {
  const i = p.input as Record<string, any>;
  const when = [i.due ? dayLabel(i.due) : "", i.time ? timeLabel(i.time) : ""].filter(Boolean).join(", ");
  switch (p.capability) {
    case "tasks.create":
      return { title: `${i.reminder ? "Create reminder" : "Add task"}: ${i.title ?? "(untitled)"}`, ...(when ? { detail: when } : {}) };
    case "tasks.update":
      return { title: `Change task${i.title ? `: ${i.title}` : ""}`, ...(when ? { detail: when } : {}) };
    case "tasks.complete":
      return { title: "Mark a task done" };
    case "memory.add":
      return { title: `Remember: ${i.content ?? ""}` };
    default:
      return { title: p.capability };
  }
}

const DONE: Record<string, string> = { "tasks.create": "Created", "tasks.update": "Changed", "tasks.complete": "Completed", "memory.add": "Remembered" };
const STATE: Record<string, string> = { proposed: "Approval required", approved: "Approved", executing: "Running…", succeeded: "Done", failed: "Failed", rejected: "Rejected", cancelled: "Cancelled", interrupted: "Outcome unknown" };

/**
 * A proposal, shown and approved as FeltKit holds it (`live`): the card describes the stored
 * input that will run, and Approve sends that input's digest back, so an approval binds to the
 * exact operation shown (a record from before FeltKit kept digests has none, and FeltKit runs its
 * stored input). The message's copy only fills in until the live record arrives, and cannot be
 * approved.
 */
function ProposalCard({ proposal, live, onApprove, onReject }: { proposal: Proposal; live?: OwnAction; onApprove: (shown: OwnAction) => Promise<unknown>; onReject: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const state = live?.state ?? proposal.state;
  const { title, detail } = describe(live ? { ...proposal, capability: live.capability, input: live.input } : proposal);
  const act = (f: () => Promise<unknown>) => () => {
    setBusy(true);
    void f().finally(() => setBusy(false));
  };
  return (
    <div className={`action-card ${state === "proposed" ? "proposed" : state === "succeeded" ? "succeeded" : state === "failed" || state === "interrupted" ? "failed" : "rejected"}`} data-testid="proposal">
      <div className="row between">
        <span className="action-summary">
          {state === "succeeded" ? `${DONE[proposal.capability] ?? "Done"}: ${title.replace(/^[^:]+: /, "")}` : title}
        </span>
        <span className={`badge ${state === "proposed" ? "proposed" : state === "succeeded" ? "succeeded" : state === "failed" || state === "interrupted" ? "failed" : "rejected"}`}>{STATE[state] ?? state}</span>
      </div>
      {detail && <div className="small muted">{detail}</div>}
      <div className="evidence">
        proposed by {live?.proposedBy?.replace(/^model:/, "") ?? "the model"}
        {live?.decidedBy ? ` · ${state === "rejected" ? "rejected" : "approved"} by ${live.decidedBy.replace(/^user:/, "")}` : ""}
        {live?.outcome?.activityId ? ` · receipt ${live.outcome.activityId.slice(0, 12)}` : ""}
      </div>
      {live?.outcome && !live.outcome.ok && <div className="error-text small">{live.outcome.error?.message}</div>}
      {state === "proposed" && (
        <div className="row end">
          <button className="secondary" disabled={busy} onClick={act(onReject)}>Reject</button>
          <button disabled={busy || live?.state !== "proposed"} onClick={live ? act(() => onApprove(live)) : undefined}>Approve</button>
        </div>
      )}
    </div>
  );
}

const newClientId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

const EXAMPLES = [
  "Remind me to follow up with John tomorrow at 10am",
  "What should I focus on today?",
  "Remember that Sam is my manager",
  "Help me plan my week",
  "What am I forgetting?",
  "Add renew passport to my list, it's urgent",
];

/** Text another surface (the browser extension) asks Chat to send as a new turn. `nonce` makes the same text sendable twice. */
export type Compose = { text: string; nonce: number };

export function Chat({ conversationId, onConversation, onError, name, compose }: { conversationId: string | null; onConversation: (id: string | null) => void; onError: (e: unknown) => void; name: string | null; compose?: Compose | null }) {
  const conversations = useQuery(api.conversations.list) ?? [];
  const messagesState = useQueryState(api.conversations.messagesOf, conversationId ? { conversationId } : "skip");
  const messages = messagesState.data ?? [];
  // An address (#/chat/<id>) the server does not answer: unknown, or not this account's. Said as such, never shown as
  // an empty new conversation that a message would silently start somewhere else.
  const unavailable = Boolean(conversationId && messagesState.error);
  const actions = (useQuery(api.actions.list, { limit: 500 }) ?? []) as Action[];
  const turn = useAction(api.turn.turn);
  const own = useOwnActions({ limit: 200 });
  // Proposals waiting for approval, followed on their own: the list above is the newest 200 actions,
  // observations included, so a proposal still open could fall out of it.
  const waiting = useOwnActions({ state: "proposed" });
  const live = useMemo(() => new Map([...(waiting.actions ?? []), ...(own.actions ?? [])].map((a) => [a.actionId, a])), [waiting.actions, own.actions]);
  const approve = useMutation(api.actions.approve);
  const reject = useMutation(api.actions.reject);
  // Work handed to the person's agent from this conversation (feltkit/agentwork.ts), by the message that asked.
  // A server without agent work (deployed before it, while this client is newer) answers with an error:
  // then there is simply no Work on this, and the conversation works as before.
  const workState = useQueryState(api.agentwork.list, conversationId ? { conversationId } : "skip");
  const agentWorkAvailable = !workState.error;
  const work = workState.data ?? [];
  const workFor = useMemo(() => new Map(work.map((w) => [w.messageId, w])), [work]);
  const startWork = useMutation(api.agentwork.start);
  const answerWork = useMutation(api.agentwork.answer);
  const cancelWork = useMutation(api.agentwork.cancel);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [showThreads, setShowThreads] = useState(false);
  const [showSuperseded, setShowSuperseded] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const byId = useMemo(() => new Map(actions.map((a) => [a.id, a])), [actions]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pending, turn.text.length]);
  // The turn's conversation, as soon as the server names it (a new conversation starts with the turn).
  const started = turn.events.find((e) => e.type === "turn") as { conversationId?: string } | undefined;
  useEffect(() => {
    if (started?.conversationId && started.conversationId !== conversationId) onConversation(started.conversationId);
  }, [started?.conversationId]);

  const submit = async (text: string) => {
    const t = text.trim();
    if (!t || pending || unavailable) return;
    setPending(t);
    setDraft("");
    try {
      const r = await turn.run({ text: t, clientId: newClientId(), ...(conversationId ? { conversationId } : {}) });
      if (r.conversationId !== conversationId) onConversation(r.conversationId);
    } catch (e) {
      if ((e as { message?: string })?.message !== "Cancelled.") {
        setDraft(t);
        onError(e);
      }
    } finally {
      setPending(null);
      own.refresh();
      input.current?.focus();
    }
  };
  const sentCompose = useRef(0);
  useEffect(() => {
    if (!compose || compose.nonce === sentCompose.current) return;
    sentCompose.current = compose.nonce;
    void submit(compose.text);
  }, [compose?.nonce]);
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit(draft);
    }
  };
  const visible = showSuperseded ? messages : messages.filter((m) => !m.supersededBy);
  const supersededCount = messages.length - messages.filter((m) => !m.supersededBy).length;
  const lastUser = [...messages].reverse().find((m) => m.role === "user" && !m.supersededBy);
  const pendingShown = pending && !messages.some((m) => m.role === "user" && m.text === pending && m.id === (started as { messageId?: string } | undefined)?.messageId);

  return (
    <div className="chat">
      <div className="chat-bar">
        <button className="ghost icon-btn" onClick={() => setShowThreads((v) => !v)} aria-expanded={showThreads} aria-label="Conversations">
          <Icon name="threads" />
        </button>
        <div className="chat-title">{unavailable ? "Conversation unavailable" : conversations.find((c) => c.id === conversationId)?.title ?? "New conversation"}</div>
        <button className="ghost icon-btn" onClick={() => (onConversation(null), setShowThreads(false), input.current?.focus())} aria-label="New conversation" title="New conversation">
          <Icon name="plus" />
        </button>
      </div>

      {showThreads && (
        <div className="threads" role="dialog" aria-label="Conversations">
          {conversations.length === 0 && <p className="muted pad">No conversations yet.</p>}
          {conversations.map((c) => (
            <button key={c.id} className={`thread ${c.id === conversationId ? "on" : ""}`} onClick={() => (onConversation(c.id), setShowThreads(false))}>
              <span className="thread-title">{c.title}</span>
              <span className="muted small">{ago(c.updatedAt)}</span>
            </button>
          ))}
        </div>
      )}

      {conversationId && !unavailable && <Provenance conversationId={conversationId} />}

      <div className="messages" aria-live="polite">
        {unavailable ? (
          <div className="empty" data-testid="conversation-unavailable" role="status">
            <h1>This conversation isn't available</h1>
            <p className="muted">It doesn't exist, or it isn't yours. Nothing was opened in its place.</p>
            <div className="examples">
              <button className="chip" onClick={() => onConversation(null)}>Start a new conversation</button>
            </div>
          </div>
        ) : !conversationId && !pending ? (
          <div className="empty">
            <div className="empty-mark" aria-hidden="true">◐</div>
            <h1>{name ? `Hi ${name}.` : "Hi."} What are we getting done?</h1>
            <p className="muted">I keep track of your tasks, reminders and the things you tell me, and I show my work: everything I change is in Activity, and anything destructive waits for your OK.</p>
            <div className="examples">
              {EXAMPLES.map((e) => (
                <button key={e} className="chip" onClick={() => void submit(e)}>
                  {e}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {supersededCount > 0 && (
              <button className="link small center-text" onClick={() => setShowSuperseded((v) => !v)}>
                {showSuperseded ? "Hide" : "Show"} {supersededCount} edited-away message{supersededCount > 1 ? "s" : ""}
              </button>
            )}
            {visible.map((m) => (
              <div key={m.id} className={`msg ${m.role} ${m.supersededBy ? "superseded" : ""}`}>
                {editing?.id === m.id ? (
                  <form
                    className="edit-form"
                    onSubmit={(e: FormEvent) => {
                      e.preventDefault();
                      const text = editing.text.trim();
                      setEditing(null);
                      // An edit is asked as a new turn; the original and what it did stay in the history.
                      if (text && text !== m.text) void submit(text);
                    }}
                  >
                    <textarea value={editing.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} rows={2} autoFocus aria-label="Edit message" />
                    <div className="row end">
                      <button type="button" className="ghost" onClick={() => setEditing(null)}>Cancel</button>
                      <button type="submit">Send edit</button>
                    </div>
                  </form>
                ) : (
                  m.text ? (
                    <div className="bubble">
                      <Markdown text={m.text} />
                      {m.agent && (
                        <div className="provenance" title={`Recorded as ${m.agent.generations.length} generation record(s) on ${m.agent.taskId}`}>
                          {m.agent.model}
                          {m.agent.reference ? ` · ${m.agent.reference}` : ""}
                          {m.agent.cancelled ? " · stopped" : ""}
                        </div>
                      )}
                    </div>
                  ) : null
                )}
                {m.agent?.proposals
                  .filter((p) => p.effect === "consequential")
                  .map((p) => (
                    <ProposalCard key={p.actionId} proposal={p} live={live.get(p.actionId)} onApprove={(shown) => own.approve(shown).catch(onError)} onReject={() => own.reject(p).catch(onError)} />
                  ))}
                {m.agent && m.agent.proposals.some((p) => p.effect === "observation") && (
                  <div className="evidence">looked at: {[...new Set(m.agent.proposals.filter((p) => p.effect === "observation").map((p) => p.capability))].join(", ")}</div>
                )}
                {m.actionIds?.map((id) => {
                  const a = byId.get(id);
                  if (!a) return null;
                  return (
                    <div key={id} className={`action-card ${a.status}`}>
                      <div className="row between">
                        <span className="action-summary">{a.summary}</span>
                        <StatusBadge status={a.status} />
                      </div>
                      {a.evidence && <Evidence evidence={a.evidence} />}
                      {a.error && <div className="error-text small">{a.error.message}</div>}
                      {a.status === "proposed" && (
                        <div className="row end">
                          <button className="secondary" onClick={() => void reject({ id }).catch(onError)}>Reject</button>
                          <button className="danger" disabled={!a.digest} onClick={() => a.digest && void approve({ id, digest: a.digest }).catch(onError)}>Approve</button>
                        </div>
                      )}
                    </div>
                  );
                })}
                {m.role === "assistant" && !m.supersededBy && m.suggestions?.length ? (
                  <div className="suggestions">
                    {m.suggestions.map((s) => (
                      <button key={s} className="chip" onClick={() => void submit(s)} disabled={!!pending}>
                        {s}
                      </button>
                    ))}
                  </div>
                ) : null}
                {m.role === "user" && workFor.get(m.id) && (
                  <AgentWorkCard
                    work={workFor.get(m.id)!}
                    onAnswer={(interactionId, answer) => answerWork({ id: workFor.get(m.id)!.id, interactionId, ...answer }).then(() => undefined, onError)}
                    onStop={() => void cancelWork({ id: workFor.get(m.id)!.id }).catch(onError)}
                  />
                )}
                {m.role === "user" && !m.supersededBy && editing?.id !== m.id && (
                  <div className="msg-tools">
                    <button className="ghost tiny" onClick={() => setEditing({ id: m.id, text: m.text })} aria-label="Edit"><Icon name="edit" size={14} /> Edit</button>
                    {agentWorkAvailable && (!workFor.get(m.id) || workFor.get(m.id)!.agent.state === "unavailable") && (
                      <button className="ghost tiny" onClick={() => void startWork({ messageId: m.id }).catch(onError)} title="Hand this to your agent: it keeps working after you leave, asks you here if it needs a decision, and records what it did.">
                        Work on this
                      </button>
                    )}
                    {m.id === lastUser?.id && (
                      <button className="ghost tiny" onClick={() => void submit(m.text)} aria-label="Ask again"><Icon name="retry" size={14} /> Ask again</button>
                    )}
                  </div>
                )}
              </div>
            ))}
            {pending && (
              <>
                {pendingShown && <div className="msg user"><div className="bubble">{pending}</div></div>}
                <div className="msg assistant">
                  {turn.text ? (
                    <div className="bubble streaming" data-testid="streaming"><Markdown text={turn.text} /></div>
                  ) : (
                    <div className="bubble typing" aria-label="Working"><span /><span /><span /></div>
                  )}
                </div>
              </>
            )}
          </>
        )}
        <div ref={end} />
      </div>

      {!unavailable && (
      <form className="composer" onSubmit={(e) => (e.preventDefault(), void submit(draft))}>
        <textarea ref={input} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} placeholder="Ask, tell, or remind…" rows={1} aria-label="Message" maxLength={4000} />
        {pending ? (
          <button type="button" className="send stop" onClick={() => turn.cancel()} aria-label="Stop">
            <Icon name="x" />
          </button>
        ) : (
          <button type="submit" className="send" disabled={!draft.trim()} aria-label="Send">
            <Icon name="send" />
          </button>
        )}
      </form>
      )}
    </div>
  );
}


/**
 * Where this conversation's parts came from (feltkit/continuity.ts): each Multiplayer message, browser
 * or iOS share, research run and task, with its own surface, what was asked and shared, AuthBoundry's
 * decision and what was done. A continued conversation never borrows an earlier part's surface or
 * authority. And how to carry it on in Multiplayer.
 */
function Provenance({ conversationId }: { conversationId: string }) {
  const data = useQuery(api.continuity.of, { conversationId });
  const run = useMutation(api.invocations.run);
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!data) return null;
  const outside = data.entries.filter((e) => e.kind === "interaction" || e.kind === "invocation");
  return (
    <details className="provenance" data-testid="provenance">
      <summary className="small muted">Where this came from{outside.length ? ` (${[...new Set(outside.map((e) => e.surface.split(" (")[0]))].join(", ")})` : ""}</summary>
      <ul className="small">
        {data.entries.map((w) => (
          <li key={w.ref} data-kind={w.kind}>
            <strong>{w.surface}</strong>{w.kind === "research" || w.kind === "task" ? ` · ${w.kind}` : ""} · {w.state}
            {w.asked && <div>Asked: “{w.asked}”</div>}
            {w.shared.length > 0 && <div>Shared: {w.shared.join("; ")}</div>}
            {w.inferred && <div className="muted">Read as: {w.inferred}</div>}
            {w.authority && <div className="muted">Authority: {w.authority.capability}: {w.authority.outcome}{w.authority.delegationId ? ` (delegation ${w.authority.delegationId})` : ""}{w.authority.reason ? ` (${w.authority.reason})` : ""}</div>}
            {w.did && <div className="muted">{w.did}</div>}
            {w.run && <button className="tiny" data-testid="run-invocation" onClick={() => void run({ invocationId: w.run! }).catch((e) => setProblem(String((e as Error).message ?? e)))}>Run it</button>}
            {w.xPostId && <PublishOnX postId={w.xPostId} />}
          </li>
        ))}
      </ul>
      {problem && <p className="small" role="alert">{problem}</p>}
      <p className="small muted">
        Carry this on in Multiplayer: send <code>{data.continueWith}</code> to Anywhere Aide in a direct message.{" "}
        <button className="link small" onClick={() => void navigator.clipboard?.writeText(data.continueWith).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</button>
      </p>
    </details>
  );
}

/**
 * Replying on X, as the bot, to a post you mentioned it in: only what you type here, only when you
 * press Publish, and only if you've allowed Anywhere Aide to publish for you (AuthBoundry). Nothing from
 * this conversation is ever published by itself.
 */
function PublishOnX({ postId }: { postId: string }) {
  const publish = useMutation(api.xsurface.publish);
  const [text, setText] = useState("");
  const [result, setResult] = useState<string | null>(null);
  return (
    <details className="small" data-testid="publish-on-x">
      <summary className="muted">Reply publicly on X…</summary>
      <p className="muted">Everything here stays private unless you publish it. What you type below is posted publicly, as the bot, in reply to your post.</p>
      <textarea value={text} maxLength={280} rows={3} onChange={(e) => setText(e.target.value)} aria-label="Public reply on X" />
      <div>
        <button className="tiny" disabled={!text.trim()} onClick={() => void publish({ postId, text }).then((r) => setResult(r.status === "pending" ? "Queued: it will be posted shortly." : `Not published: ${r.reason}`), (e) => setResult(String((e as Error).message ?? e)))}>Publish on X</button>{" "}
        <span className="muted">{text.length}/280</span>
      </div>
      {result && <p data-testid="publish-result">{result}</p>}
    </details>
  );
}

type AgentWorkView = {
  id: string;
  routedBy: "explicit" | "rules";
  reason: string;
  agent: {
    state: string;
    workId?: string;
    summary?: string;
    decision?: string;
    operations?: Array<{ capability: string; operationId: string; state: string }>;
    questions?: Array<{ interactionId: string; kind: string; prompt: string; options: Array<{ id: string; label: string }>; allowFreeform: boolean }>;
    answers?: Array<{ interactionId: string }>;
    cancel?: { requestedAt: number };
  };
};

const WORK_STATE: Record<string, string> = {
  submitting: "Handing over",
  accepted: "Working",
  waiting: "Needs your answer",
  blocked: "Stuck",
  cancelling: "Stopping",
  completed: "Done",
  cancelled: "Stopped",
  refused: "Refused",
  expired: "No longer followed",
  unavailable: "No agent connected",
};
const ACTIVE = new Set(["submitting", "accepted", "waiting", "blocked"]);

/** One piece of work the person handed to their agent: where it is, what it asks, what it did. */
function AgentWorkCard({ work, onAnswer, onStop }: { work: AgentWorkView; onAnswer: (interactionId: string, answer: { optionId?: string; text?: string }) => Promise<void>; onStop: () => void }) {
  const { agent } = work;
  const answered = new Set((agent.answers ?? []).map((a) => a.interactionId));
  const open = (agent.questions ?? []).filter((q) => !answered.has(q.interactionId));
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const send = async (interactionId: string, answer: { optionId?: string; text?: string }) => {
    setSending(true);
    try {
      await onAnswer(interactionId, answer);
      setReply("");
    } finally {
      setSending(false);
    }
  };
  return (
    <div className={`action-card agent-work ${agent.state}`} data-testid="agent-work">
      <div className="row between">
        <span className="action-summary">Your agent · {WORK_STATE[agent.state] ?? agent.state}</span>
        {ACTIVE.has(agent.state) && !agent.cancel && (
          <button className="secondary tiny" onClick={onStop}>Stop</button>
        )}
      </div>
      <div className="muted small">{work.routedBy === "explicit" ? "You chose Work on this." : `Handed over because ${work.reason}.`}</div>
      {agent.summary && agent.state !== "waiting" && <div className="small">{agent.summary}</div>}
      {open.map((q) => (
        <div key={q.interactionId} className="agent-question">
          <div><strong>{q.prompt}</strong></div>
          {q.options.length > 0 && (
            <div className="row end">
              {q.options.map((o) => (
                <button key={o.id} className={/deny|reject|no/i.test(`${o.id} ${o.label}`) ? "secondary" : ""} disabled={sending} onClick={() => void send(q.interactionId, { optionId: o.id })}>
                  {o.label}
                </button>
              ))}
            </div>
          )}
          {q.allowFreeform && (
            <form className="row" onSubmit={(e) => (e.preventDefault(), reply.trim() && void send(q.interactionId, { text: reply.trim() }))}>
              <input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Your answer" aria-label="Your answer" maxLength={2000} />
              <button type="submit" disabled={sending || !reply.trim()}>Answer</button>
            </form>
          )}
        </div>
      ))}
      {agent.operations && agent.operations.length > 0 && (
        <div className="evidence">did: {agent.operations.map((o) => `${o.capability} ${o.state}`).join(", ")}</div>
      )}
      {agent.workId && <div className="muted tiny">work {agent.workId}</div>}
    </div>
  );
}
