import { useState } from 'react';
import type { GitInteractiveRebaseParams, GitRebasePlan, GitRebaseStep } from '@lattice/protocol';
import { Button, Icon, IconButton, useEscapeKey } from '@lattice/ui/core';
import { displayTime, shortSha } from './format';

type Action = GitRebaseStep['action'];

interface Row {
  sha: string;
  subject: string;
  author: string;
  time: number;
  action: Action;
  message: string;
}

/** Edits the todo list of a local interactive rebase before it starts. */
export function RebaseDialog({
  plan,
  onClose,
  onSubmit,
}: {
  plan: GitRebasePlan;
  onClose: () => void;
  onSubmit: (params: GitInteractiveRebaseParams) => Promise<void>;
}) {
  const [rows, setRows] = useState<Row[]>(() =>
    plan.commits.map((commit) => ({ ...commit, action: 'pick', message: '' })),
  );
  const [busy, setBusy] = useState(false);

  useEscapeKey(true, onClose);

  const firstKept = rows.findIndex((row) => row.action !== 'drop');
  const invalidSquash = rows.some(
    (row, index) =>
      (row.action === 'squash' || row.action === 'fixup') && (firstKept === -1 || index <= firstKept),
  );

  const update = (index: number, patch: Partial<Row>) => {
    setRows((current) => current.map((row, offset) => (offset === index ? { ...row, ...patch } : row)));
  };
  const move = (index: number, direction: -1 | 1) => {
    setRows((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  };
  const submit = async () => {
    if (invalidSquash) return;
    setBusy(true);
    try {
      await onSubmit({
        base: plan.base,
        root: plan.root,
        steps: rows.map<GitRebaseStep>((row) => ({
          sha: row.sha,
          action: row.action,
          // A blank message keeps the one git prepares; never send an empty commit message.
          ...((row.action === 'reword' || row.action === 'squash') && row.message.trim()
            ? { message: row.message }
            : {}),
        })),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="git-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="git-modal" role="dialog" aria-modal="true" aria-label="Interactive Rebase">
        <div className="git-modal-head">
          <Icon name="git-merge" size={14} />
          <span>Interactive Rebase</span>
          <span className="lat-faint">
            {plan.root ? 'from the first commit' : `onto ${shortSha(plan.base ?? '')}`}
          </span>
          <span className="grow" />
          <IconButton icon="close" label="Close" onClick={onClose} />
        </div>
        <div className="git-rebase-list">
          {rows.length === 0 ? (
            <div className="git-modal-empty">There are no local commits to rebase.</div>
          ) : (
            rows.map((row, index) => {
              const noParent = firstKept === -1 || index <= firstKept;
              return (
                <div key={row.sha} className={`git-rebase-row action-${row.action}`}>
                  <div className="git-rebase-line">
                    <select
                      className="lat-select git-rebase-action"
                      value={row.action}
                      aria-label={`Action for ${shortSha(row.sha)}`}
                      onChange={(event) => update(index, { action: event.target.value as Action })}
                    >
                      <option value="pick">pick</option>
                      <option value="reword">reword</option>
                      <option value="squash" disabled={noParent}>
                        squash
                      </option>
                      <option value="fixup" disabled={noParent}>
                        fixup
                      </option>
                      <option value="drop">drop</option>
                    </select>
                    <span className="mono sha">{shortSha(row.sha)}</span>
                    <span className="subject" title={row.subject}>
                      {row.subject}
                    </span>
                    <span className="author">{row.author}</span>
                    <span className="time">{displayTime(row.time)}</span>
                    <IconButton
                      icon="arrow-up"
                      label="Move earlier"
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    />
                    <IconButton
                      icon="arrow-down"
                      label="Move later"
                      disabled={index === rows.length - 1}
                      onClick={() => move(index, 1)}
                    />
                  </div>
                  {(row.action === 'reword' || row.action === 'squash') && (
                    <textarea
                      className="lat-textarea git-rebase-message"
                      placeholder={
                        row.action === 'reword' ? 'New commit message' : 'Commit message after squash'
                      }
                      value={row.message}
                      onChange={(event) => update(index, { message: event.target.value })}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
        <div className="git-modal-foot">
          <span className="lat-faint">
            {invalidSquash
              ? 'The first kept commit cannot be squashed or fixed up.'
              : 'Rewrites local unpushed commits in this order (oldest first).'}
          </span>
          <span className="grow" />
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon="check"
            disabled={busy || invalidSquash || rows.every((row) => row.action === 'drop')}
            onClick={() => void submit()}
          >
            Start Rebase
          </Button>
        </div>
      </div>
    </div>
  );
}
