/**
 * The agent panel (spec §9, §13).
 *
 * This is the run view only: the plan, progress, approvals, proposals and
 * report. The provider/model selectors and the task composer are owned by
 * the AI panel and shared with Chat, so an agent run never shows a second
 * set of controls.
 */
import { useCallback, useEffect, useState } from 'react';
import type {
  AgentEvent,
  AgentEventType,
  AgentRevertPreview,
  AgentRunState,
} from '../../../shared/agent-types';
import { Icon, IconButton, Popover, type IconName } from '../../components/ui';
import { useTabs } from '../../stores/tabs';
import { useWorkspace } from '../../stores/workspace';
import { useFileOpener } from '../workspace/hooks/useFileOpener';
import { pathBaseName, pathJoin } from '../../utils/path';
import { ProposalReview } from './ProposalReview';
import { AgentPermissionSettings } from './AgentPermissionSettings';
import { PlanReview } from './PlanReview';
import { useAgent } from './useAgent';

/** The one-line status header keeps the user-facing words short. */
const STATUS: Record<
  AgentRunState,
  { label: string; tone: string; icon: IconName }
> = {
  idle: { label: 'Idle', tone: 'idle', icon: 'info' },
  planning: { label: 'Planning', tone: 'planning', icon: 'ai' },
  waitingForPlan: { label: 'Planning', tone: 'planning', icon: 'ai' },
  running: { label: 'Running', tone: 'running', icon: 'ai' },
  waitingForApproval: {
    label: 'Waiting for approval',
    tone: 'approval',
    icon: 'shield',
  },
  completed: { label: 'Done', tone: 'success', icon: 'success' },
  failed: { label: 'Failed', tone: 'failed', icon: 'error' },
  cancelled: { label: 'Failed', tone: 'failed', icon: 'error' },
};

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The display state of one timeline step. */
type TimelineStatus = 'pending' | 'running' | 'done' | 'failed';

/** One compact line inside a timeline step. */
interface TimelineLine {
  key: string;
  type: AgentEventType;
  /** The full sentence of the event (kept for the tooltip and detail view). */
  text: string;
  tool?: string;
  target?: string;
  /** Extra detail shown only when a tool line is expanded. */
  detail: string[];
  error?: string;
  status: TimelineStatus;
  /** How many identical events this display line represents. */
  count: number;
}

/** One group of events: a run step, the setup or the terminal event. */
interface TimelineStep {
  key: string;
  title: string;
  status: TimelineStatus;
  lines: TimelineLine[];
  terminal: boolean;
}

const TIMELINE_ICON: Record<TimelineStatus, IconName> = {
  pending: 'info',
  running: 'ai',
  done: 'check',
  failed: 'error',
};

/** A best-effort target for a tool result, derived from its text. */
function toolTarget(result: string | undefined): string | undefined {
  if (result === undefined) {
    return undefined;
  }
  const change = /The change of "([^"]+)"/.exec(result);
  if (change !== null) {
    return change[1];
  }
  const listing = /^([^\n:]{1,120}):\n/.exec(result);
  return listing?.[1];
}

/** The title of a terminal step. */
function terminalTitle(type: AgentEventType): string {
  if (type === 'run-finished') {
    return 'Finished';
  }
  if (type === 'run-failed') {
    return 'Failed';
  }
  if (type === 'run-cancelled') {
    return 'Stopped';
  }
  return 'Run';
}

/**
 * Groups the flat run events into compact display steps.
 *
 * This is a view model only: the events themselves are never changed. A
 * `step-started` event opens a block, the tool call and its result are one
 * line, and consecutive identical lines are folded into one line with a
 * count so a genuine duplicate stays visible.
 */
function buildTimeline(events: readonly AgentEvent[]): TimelineStep[] {
  const steps: TimelineStep[] = [];
  let currentIndex = -1;

  const currentStep = (): TimelineStep | null =>
    currentIndex < 0 ? null : steps[currentIndex] ?? null;

  const push = (step: TimelineStep, line: TimelineLine): void => {
    const previous = step.lines[step.lines.length - 1];
    if (
      previous !== undefined &&
      previous.type === line.type &&
      previous.text === line.text &&
      previous.tool === line.tool &&
      previous.target === line.target &&
      previous.error === line.error
    ) {
      previous.count += 1;
      return;
    }
    step.lines.push(line);
  };

  const start = (
    title: string,
    key: string,
    terminal = false,
  ): TimelineStep => {
    const step: TimelineStep = {
      key,
      title,
      status: 'pending',
      lines: [],
      terminal,
    };
    steps.push(step);
    currentIndex = steps.length - 1;
    return step;
  };

  // The tool call that is waiting for its result, so the pair is one line.
  let pendingTool: TimelineLine | null = null;

  for (const event of events) {
    if (event.type === 'step-started') {
      start(event.summary, `step-${event.step}-${event.at}`);
      pendingTool = null;
      continue;
    }

    if (
      event.type === 'run-finished' ||
      event.type === 'run-failed' ||
      event.type === 'run-cancelled'
    ) {
      const title = terminalTitle(event.type);
      const active = currentStep();
      const step =
        active !== null && active.terminal && active.title === title
          ? active
          : start(title, `${event.type}-${event.step}-${event.at}`, true);
      push(step, {
        key: `terminal-${event.step}-${event.at}`,
        type: event.type,
        text: event.summary,
        detail: [],
        error: event.error,
        status: event.type === 'run-finished' ? 'done' : 'failed',
        count: 1,
      });
      pendingTool = null;
      continue;
    }

    if (currentStep() === null) {
      start('Run', `pre-${event.step}-${event.at}`);
    }
    const step = steps[currentIndex] as TimelineStep;

    if (event.type === 'tool-called' && event.tool !== undefined) {
      const line: TimelineLine = {
        key: `tool-${event.step}-${event.at}`,
        type: event.type,
        text: event.summary,
        tool: event.tool,
        detail: [event.summary],
        status: 'running',
        count: 1,
      };
      push(step, line);
      pendingTool = line;
      continue;
    }

    if (event.type === 'tool-result' && event.tool !== undefined) {
      if (pendingTool !== null && pendingTool.tool === event.tool) {
        pendingTool.status = event.error === undefined ? 'done' : 'failed';
        pendingTool.target = toolTarget(event.result);
        pendingTool.error = event.error;
        pendingTool.detail = [
          pendingTool.text,
          event.summary,
          event.result ?? '',
          event.error ?? '',
        ].filter((entry) => entry.length > 0);
        pendingTool = null;
        continue;
      }
      push(step, {
        key: `result-${event.step}-${event.at}`,
        type: event.type,
        text: event.summary,
        tool: event.tool,
        detail: [event.result ?? '', event.error ?? ''].filter(
          (entry) => entry.length > 0,
        ),
        error: event.error,
        status: event.error === undefined ? 'done' : 'failed',
        count: 1,
      });
      continue;
    }

    push(step, {
      key: `event-${event.step}-${event.at}`,
      type: event.type,
      text: event.summary,
      detail: event.error === undefined ? [] : [event.error],
      error: event.error,
      status: event.error === undefined ? 'done' : 'failed',
      count: 1,
    });
  }

  for (const [index, step] of steps.entries()) {
    if (step.terminal) {
      continue;
    }
    if (step.lines.length === 0) {
      // A step that ended without an event of its own is still complete when
      // a later step or the terminal event follows it.
      if (index < steps.length - 1) {
        step.status = 'done';
      }
      continue;
    }
    if (step.lines.some((line) => line.status === 'failed')) {
      step.status = 'failed';
    } else if (step.lines.some((line) => line.status === 'running')) {
      step.status = 'running';
    } else if (step.lines.some((line) => line.status === 'done')) {
      step.status = 'done';
    }
  }

  return steps;
}

/** The short status word of a timeline step. */
const TIMELINE_LABEL: Record<TimelineStatus, string> = {
  pending: 'Pending',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
};


export function AgentPanel(): React.JSX.Element {
  const agent = useAgent();
  const tabs = useTabs();
  const workspace = useWorkspace();
  const { openFile } = useFileOpener();
  const [busy, setBusy] = useState(false);
  const [openProposal, setOpenProposal] = useState<string | null>(null);
  const [revertPreview, setRevertPreview] = useState<AgentRevertPreview | null>(
    null,
  );
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const [auditOpen, setAuditOpen] = useState(false);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const state = agent.state;
  const active =
    state.runId !== null &&
    (state.state === 'planning' ||
      state.state === 'waitingForPlan' ||
      state.state === 'running' ||
      state.state === 'waitingForApproval');
  const status = STATUS[state.state];

  // The changes of the run are the ones of the active run.
  useEffect(() => {
    setOpenProposal(null);
    setRevertPreview(null);
    setConfirmed(new Set());
  }, [state.runId]);

  useEffect(() => {
    if (state.runId === null) {
      setRunStartedAt(null);
      return;
    }
    const fromEvent =
      state.events.find(
        (event) => event.runId === state.runId && event.type === 'run-started',
      )?.at ?? state.events.find((event) => event.runId === state.runId)?.at;
    setRunStartedAt(fromEvent ?? Date.now());
  }, [state.runId]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const handleAccept = useCallback(
    async (proposalId: string): Promise<void> => {
      setBusy(true);
      const error = await agent.acceptProposal(proposalId);
      setBusy(false);
      if (error === null) {
        setOpenProposal(null);
      }
    },
    [agent],
  );

  const handleAnswerPlan = useCallback(
    async (
      decision: 'approve' | 'reject',
      edits: { stepId: string; description: string }[],
    ): Promise<void> => {
      if (state.plan === null) {
        return;
      }
      setBusy(true);
      await agent.answerPlan(state.plan.id, decision, edits);
      setBusy(false);
    },
    [agent, state.plan],
  );

  /** The files with unsaved changes (the main process re-checks the disk). */
  const dirtyPaths = useCallback(
    (): string[] =>
      tabs.state.tabs
        .filter((tab) => tab.isDirty && tab.filePath !== null)
        .map((tab) => tab.filePath as string),
    [tabs.state.tabs],
  );

  const handlePreviewRevert = useCallback(async (): Promise<void> => {
    setBusy(true);
    const preview = await agent.previewRevert(dirtyPaths());
    setBusy(false);
    if (preview !== null) {
      setRevertPreview(preview);
      setConfirmed(new Set());
    }
  }, [agent, dirtyPaths]);

  const handleToggleConfirm = useCallback((filePath: string): void => {
    setConfirmed((current) => {
      const next = new Set(current);
      if (next.has(filePath)) {
        next.delete(filePath);
      } else {
        next.add(filePath);
      }
      return next;
    });
  }, []);

  const handleConfirmRevert = useCallback(async (): Promise<void> => {
    if (revertPreview === null) {
      return;
    }
    setBusy(true);
    const result = await agent.revert([...confirmed], dirtyPaths());
    setBusy(false);
    if (result !== null) {
      setRevertPreview(null);
      setConfirmed(new Set());
    }
  }, [agent, confirmed, dirtyPaths, revertPreview]);

  const revertCount =
    revertPreview === null
      ? 0
      : revertPreview.files.filter(
          (file) =>
            file.conflict === null || confirmed.has(file.path),
        ).length;

  const shown =
    state.proposals.find((proposal) => proposal.id === openProposal) ??
    state.proposals[0] ??
    null;
  const elapsed =
    active && runStartedAt !== null ? formatElapsed(now - runStartedAt) : null;
  const timeline = buildTimeline(state.events);
  const changedFiles =
    state.summary?.verification?.changedFiles ??
    state.summary?.changedFiles ??
    [];
  const workspaceRoot = workspace.state.workspace?.rootPath ?? null;

  const reviewFile = useCallback(
    (relativePath: string): void => {
      const absolute =
        workspaceRoot === null
          ? relativePath
          : pathJoin(workspaceRoot, relativePath);
      void openFile(absolute);
    },
    [openFile, workspaceRoot],
  );

  return (
    <div className="agent-panel">
      <div className="agent-panel__status">
        <span
          className={`agent-panel__state agent-panel__state--${status.tone}`}
          data-state={state.state}
        >
          <Icon name={status.icon} size={12} />
          {status.label}
        </span>
        <span className={`ai-badge ai-badge--${state.kind}`}>
          {state.kind === 'cloud' ? 'CLOUD' : 'LOCAL'}
        </span>
        {state.task.length > 0 ? (
          <span className="agent-panel__task" title={state.task}>
            {state.task}
          </span>
        ) : null}
        {elapsed !== null ? (
          <span className="agent-panel__elapsed" aria-label={`Elapsed ${elapsed}`}>
            {elapsed}
          </span>
        ) : null}
        <div className="agent-panel__status-actions">
          <div className="agent-panel__popover-anchor">
            <IconButton
              label="Agent permissions"
              icon={<Icon name="shield" size={14} />}
              size="sm"
              active={permissionsOpen}
              aria-expanded={permissionsOpen}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => {
                setAuditOpen(false);
                setPermissionsOpen((open) => !open);
              }}
            />
            <Popover
              open={permissionsOpen}
              onClose={() => setPermissionsOpen(false)}
              title="Agent permissions"
              align="end"
              className="agent-panel__popover"
            >
              <AgentPermissionSettings />
            </Popover>
          </div>
          <div className="agent-panel__popover-anchor">
            <IconButton
              label="Audit history"
              icon={<Icon name="history" size={14} />}
              size="sm"
              active={auditOpen}
              aria-expanded={auditOpen}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => {
                if (!auditOpen) {
                  void agent.loadAudit();
                }
                setPermissionsOpen(false);
                setAuditOpen((open) => !open);
              }}
            />
            <Popover
              open={auditOpen}
              onClose={() => setAuditOpen(false)}
              title="Audit history"
              align="end"
              className="agent-panel__popover"
            >
              {agent.audit.length === 0 ? (
                <p className="agent-panel__audit-empty">
                  The audit history is empty. It holds metadata only.
                </p>
              ) : (
                <ol className="agent-panel__audit-list">
                  {agent.audit
                    .slice(-50)
                    .reverse()
                    .map((entry, index) => (
                      <li
                        key={`${entry.at}-${entry.step}-${index}`}
                        className="agent-panel__audit-entry"
                      >
                        <span className="agent-panel__audit-time">
                          {new Date(entry.at).toLocaleString()}
                        </span>
                        <span className="agent-panel__audit-kind">
                          {entry.kind}
                        </span>
                        <span className="agent-panel__audit-summary">
                          {entry.summary}
                        </span>
                      </li>
                    ))}
                </ol>
              )}
            </Popover>
          </div>
        </div>
      </div>

      {active ? (
        <div
          className="agent-panel__progress"
          role="progressbar"
          aria-label="Agent run progress"
        />
      ) : null}

      {agent.error !== null ? (
        <p className="agent-panel__error" role="alert">
          {agent.error}
        </p>
      ) : null}

      {state.plan !== null && state.plan.state === 'pending' ? (
        <PlanReview
          plan={state.plan}
          busy={busy}
          onAnswer={(decision, edits) => void handleAnswerPlan(decision, edits)}
        />
      ) : null}

      {state.events.length > 0 ? (
        <div className="agent-panel__timeline">
          {timeline.map((step) => (
            <div
              key={step.key}
              className={`agent-panel__step agent-panel__step--${step.status}`}
              data-status={step.status}
            >
              <div className="agent-panel__step-header">
                <Icon
                  name={TIMELINE_ICON[step.status]}
                  size={12}
                  className="agent-panel__step-icon"
                />
                <span className="agent-panel__step-title">{step.title}</span>
                <span className="agent-panel__step-status">
                  {TIMELINE_LABEL[step.status]}
                </span>
              </div>
              <div className="agent-panel__step-lines">
                {step.lines.map((line) =>
                  line.tool !== undefined ? (
                    <details
                      key={line.key}
                      className={`agent-panel__event agent-panel__event--${line.type} agent-panel__event--tool`}
                    >
                      <summary
                        className="agent-panel__event-line"
                        title={line.text}
                      >
                        <Icon name={TIMELINE_ICON[line.status]} size={12} />
                        <span className="agent-panel__event-tool">
                          {line.tool}
                        </span>
                        {line.target !== undefined ? (
                          <span className="agent-panel__event-target">
                            {line.target}
                          </span>
                        ) : null}
                        {line.count > 1 ? (
                          <span className="agent-panel__event-count">
                            ×{line.count}
                          </span>
                        ) : null}
                      </summary>
                      <div className="agent-panel__event-detail">
                        {line.detail.map((entry, index) => (
                          <p key={`${line.key}-detail-${index}`}>{entry}</p>
                        ))}
                      </div>
                    </details>
                  ) : (
                    <div
                      key={line.key}
                      className={`agent-panel__event agent-panel__event--${line.type}`}
                      title={line.text}
                    >
                      <Icon name={TIMELINE_ICON[line.status]} size={12} />
                      <span className="agent-panel__event-summary">
                        {line.text}
                      </span>
                      {line.error !== undefined ? (
                        <span className="agent-panel__event-error">
                          {line.error}
                        </span>
                      ) : null}
                      {line.count > 1 ? (
                        <span className="agent-panel__event-count">
                          ×{line.count}
                        </span>
                      ) : null}
                    </div>
                  ),
                )}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {state.approval !== null ? (
        <div className="agent-panel__approval" role="alert">
          <p className="agent-panel__approval-reason">
            {state.approval.reason}
          </p>
          {state.approval.script !== undefined ? (
            <code className="agent-panel__approval-command">
              npm run {state.approval.script}
            </code>
          ) : null}
          {state.approval.argv !== undefined ? (
            <code className="agent-panel__approval-command">
              {state.approval.argv.join(' ')}
            </code>
          ) : null}
          {state.approval.kind === 'cloud-context' ? (
            <p className="agent-panel__approval-scope">
              The provider {state.approval.providerId} (
              {state.approval.model}) would receive:{' '}
              {(state.approval.scope ?? []).join(', ')}.
            </p>
          ) : null}
          <div className="agent-panel__approval-actions">
            <button
              type="button"
              className="agent-panel__accept"
              onClick={() => void agent.approve(state.approval?.id ?? '', true)}
            >
              Allow
            </button>
            <button
              type="button"
              className="agent-panel__reject"
              onClick={() => void agent.approve(state.approval?.id ?? '', false)}
            >
              Deny
            </button>
          </div>
        </div>
      ) : null}

      {state.proposals.length > 0 ? (
        <div className="agent-panel__proposals">
          <header className="agent-panel__proposals-header">
            <span>
              {state.proposals.length} proposed change
              {state.proposals.length === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              className="agent-panel__action"
              onClick={() => void agent.acceptAll()}
              disabled={busy}
            >
              Accept all
            </button>
            <button
              type="button"
              className="agent-panel__action"
              onClick={() => void agent.rejectAll()}
              disabled={busy}
            >
              Reject all
            </button>
          </header>
          <ul className="agent-panel__proposal-list">
            {state.proposals.map((proposal) => (
              <li key={proposal.id}>
                <button
                  type="button"
                  className="agent-panel__proposal-path"
                  onClick={() => setOpenProposal(proposal.id)}
                >
                  {proposal.relativePath}
                </button>
              </li>
            ))}
          </ul>
          {shown !== null ? (
            <ProposalReview
              proposal={shown}
              busy={busy}
              onAccept={() => void handleAccept(shown.id)}
              onReject={() => void agent.rejectProposal(shown.id)}
            />
          ) : null}
        </div>
      ) : null}

      {state.summary !== null && state.summary.state !== 'running' ? (
        <div className="agent-panel__report">
          <h4 className="agent-panel__report-title">Report</h4>
          {state.summary.finalMessage.length > 0 ? (
            <p className="agent-panel__report-final">
              {state.summary.finalMessage}
            </p>
          ) : null}
          {state.summary.verification !== undefined &&
          !state.summary.verification.verified ? (
            <p
              className="agent-panel__verification agent-panel__verification--unverified"
              role="status"
              aria-label="Not verified"
            >
              <Icon name="warning" size={13} />
              <span>{state.summary.verification.summary}</span>
            </p>
          ) : null}
          {state.summary.verification?.verified === true ? (
            <p className="agent-panel__verification agent-panel__verification--ok">
              <Icon name="check" size={13} />
              <span>{state.summary.verification.summary}</span>
            </p>
          ) : null}
          <p className="agent-panel__report-meta">
            {state.summary.steps} step{state.summary.steps === 1 ? '' : 's'} ·{' '}
            {state.summary.inspected.length} inspected ·{' '}
            {state.summary.commands.length} command
            {state.summary.commands.length === 1 ? '' : 's'} run
            {state.summary.plan !== undefined && state.summary.plan !== null
              ? ` · plan ${state.summary.plan.state}${
                  state.summary.plan.degraded ? ' (minimal)' : ''
                }`
              : ''}
          </p>
          {changedFiles.length > 0 ? (
            <div className="agent-panel__report-section">
              <p className="agent-panel__report-label">Files changed</p>
              <ul className="agent-panel__report-files">
                {changedFiles.map((file) => (
                  <li key={file} className="agent-panel__report-file">
                    <span className="agent-panel__report-file-icon" aria-hidden="true">
                      M
                    </span>
                    <span className="agent-panel__report-file-name" title={file}>
                      {pathBaseName(file)}
                    </span>
                    <span className="agent-panel__report-file-path" title={file}>
                      {file}
                    </span>
                    <button
                      type="button"
                      className="agent-panel__report-file-action"
                      title="Review file"
                      onClick={() => reviewFile(file)}
                    >
                      Review
                    </button>
                    {state.revertibleRunId !== null ? (
                      <button
                        type="button"
                        className="agent-panel__report-file-action agent-panel__report-file-action--danger"
                        title="Revert this run's changes"
                        onClick={() => void handlePreviewRevert()}
                        disabled={busy}
                      >
                        Revert
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <details className="agent-panel__report-details">
            <summary>Run details</summary>
            <ul className="agent-panel__report-list">
              {state.summary.commands.map((command) => (
                <li key={command.argv.join(' ')} className="agent-panel__report-command">
                  {command.argv.join(' ')} → exit {command.exitCode ?? 'none'}
                </li>
              ))}
              {state.summary.errors.map((error, index) => (
                <li key={`error-${index}`} className="agent-panel__report-error">
                  {error}
                </li>
              ))}
              {state.summary.unresolved.map((issue, index) => (
                <li key={`issue-${index}`} className="agent-panel__report-issue">
                  {issue}
                </li>
              ))}
              {(state.summary.deviations ?? []).map((deviation, index) => (
                <li
                  key={`deviation-${index}`}
                  className="agent-panel__report-issue"
                >
                  Deviation from the plan: {deviation}
                </li>
              ))}
              {(state.summary.verification?.notes ?? []).map((note, index) => (
                <li key={`note-${index}`} className="agent-panel__report-issue">
                  {note}
                </li>
              ))}
            </ul>
          </details>
          {state.revertibleRunId !== null && changedFiles.length === 0 ? (
            <button
              type="button"
              className="agent-panel__action"
              onClick={() => void handlePreviewRevert()}
              disabled={busy}
            >
              Revert the changes of this run…
            </button>
          ) : null}
        </div>
      ) : null}

      {revertPreview !== null ? (
        <div className="agent-panel__revert" role="dialog" aria-label="Revert the changes">
          <h4 className="agent-panel__revert-title">
            Revert {revertPreview.files.length} file
            {revertPreview.files.length === 1 ? '' : 's'}
          </h4>
          <p className="agent-panel__revert-note">
            A file that changed after the run is only overwritten when you
            confirm it.
          </p>
          <ul className="agent-panel__revert-list">
            {revertPreview.files.map((file) => (
              <li
                key={file.path}
                className={`agent-panel__revert-file${
                  file.conflict === null
                    ? ''
                    : ' agent-panel__revert-file--conflict'
                }`}
              >
                <span className="agent-panel__revert-path">
                  {file.relativePath}
                </span>
                <span className="agent-panel__revert-action">
                  {file.action === 'delete' ? 'remove' : 'restore'}
                </span>
                {file.conflict === null ? (
                  <span className="agent-panel__revert-safe">safe</span>
                ) : (
                  <label className="agent-panel__revert-confirm">
                    <input
                      type="checkbox"
                      checked={confirmed.has(file.path)}
                      onChange={() => handleToggleConfirm(file.path)}
                    />
                    {file.conflict === 'dirty-buffer'
                      ? 'Overwrite my unsaved changes'
                      : 'Overwrite the newer edit on disk'}
                  </label>
                )}
              </li>
            ))}
          </ul>
          <div className="agent-panel__revert-actions">
            <button
              type="button"
              className="agent-panel__action agent-panel__action--primary"
              onClick={() => void handleConfirmRevert()}
              disabled={busy || revertCount === 0}
            >
              Revert {revertCount} file{revertCount === 1 ? '' : 's'}
            </button>
            <button
              type="button"
              className="agent-panel__action"
              onClick={() => {
                setRevertPreview(null);
                setConfirmed(new Set());
              }}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
