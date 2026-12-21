export type RequestId = number;

export interface RpcRequest {
  kind: 'request';
  id: RequestId;
  method: string;
  params?: unknown;
}

export interface RpcError {
  message: string;
  detail?: string;
  code?: string;
}

export type RpcResponse =
  { kind: 'response'; id: RequestId; result: unknown } | { kind: 'response'; id: RequestId; error: RpcError };

export interface RpcEvent {
  kind: 'event';
  event: string;
  payload?: unknown;
}

export type ToWebview = RpcResponse | RpcEvent;
export type ToHost = RpcRequest | { kind: 'ready' };

/**
 * Sent by a host when the editor shows or hides its panel. A hidden webview is only
 * hidden by CSS, so its document keeps reporting itself visible.
 */
export const PANEL_VISIBLE_EVENT = 'lattice/visible';

export const DB_METHODS = {
  init: 'db/init',
  listConnections: 'db/listConnections',
  saveConnection: 'db/saveConnection',
  deleteConnection: 'db/deleteConnection',
  forgetPassword: 'db/forgetPassword',
  testConnection: 'db/testConnection',
  cancelTest: 'db/cancelTest',
  connect: 'db/connect',
  disconnect: 'db/disconnect',
  catalog: 'db/catalog',
  execute: 'db/execute',
  cancel: 'db/cancel',
  commit: 'db/commit',
  rollback: 'db/rollback',
  fetchMore: 'db/fetchMore',
  closeResult: 'db/closeResult',
  closeSession: 'db/closeSession',
  saveSession: 'db/saveSession',
  tableData: 'db/tableData',
  search: 'db/search',
  activity: 'db/activity',
  cancelSession: 'db/cancelSession',
  previewEdits: 'db/previewEdits',
  submitEdits: 'db/submitEdits',
  ddl: 'db/ddl',
  exportData: 'db/export',
  history: 'db/history',
  savedQueries: 'db/savedQueries',
  saveGroup: 'db/saveGroup',
  deleteGroup: 'db/deleteGroup',
  reorderGroups: 'db/reorderGroups',
  moveGroup: 'db/moveGroup',
  moveConnection: 'db/moveConnection',
  saveQuery: 'db/saveQuery',
  deleteSavedQuery: 'db/deleteSavedQuery',
  clearHistory: 'db/clearHistory',
  lookupValues: 'db/lookupValues',
  redisScan: 'db/redisScan',
  redisSearchAll: 'db/redisSearchAll',
  redisValue: 'db/redisValue',
  redisCommand: 'db/redisCommand',
  redisSetTtl: 'db/redisSetTtl',
  redisDelete: 'db/redisDelete',
  redisRename: 'db/redisRename',
  redisSaveValue: 'db/redisSaveValue',
  redisDuplicate: 'db/redisDuplicate',
  redisEdit: 'db/redisEdit',
  redisDatabases: 'db/redisDatabases',
  importScan: 'db/importScan',
  importFiles: 'db/importFiles',
  importText: 'db/importText',
  importApply: 'db/importApply',
  pickFile: 'db/pickFile',
  copy: 'db/copy',
  input: 'db/input',
  confirm: 'db/confirm',
} as const;

export const GIT_METHODS = {
  init: 'git/init',
  state: 'git/state',
  log: 'git/log',
  reflog: 'git/reflog',
  commitDiff: 'git/commitDiff',
  commitFiles: 'git/commitFiles',
  fileDiff: 'git/fileDiff',
  stage: 'git/stage',
  unstage: 'git/unstage',
  discard: 'git/discard',
  stageHunks: 'git/stageHunks',
  stageLines: 'git/stageLines',
  unstageLines: 'git/unstageLines',
  unstageHunks: 'git/unstageHunks',
  discardHunks: 'git/discardHunks',
  commit: 'git/commit',
  saveDraft: 'git/saveDraft',
  fetch: 'git/fetch',
  pull: 'git/pull',
  push: 'git/push',
  checkout: 'git/checkout',
  createBranch: 'git/createBranch',
  deleteBranch: 'git/deleteBranch',
  renameBranch: 'git/renameBranch',
  merge: 'git/merge',
  rebase: 'git/rebase',
  abortOperation: 'git/abortOperation',
  cherryPick: 'git/cherryPick',
  revertCommit: 'git/revertCommit',
  rewordCommit: 'git/rewordCommit',
  reset: 'git/reset',
  createTag: 'git/createTag',
  deleteTag: 'git/deleteTag',
  stash: 'git/stash',
  blame: 'git/blame',
  fileHistory: 'git/fileHistory',
  remotes: 'git/remotes',
  openFile: 'git/openFile',
  branchesContaining: 'git/branchesContaining',
  commitSignature: 'git/commitSignature',
  resolveRevision: 'git/resolveRevision',
  fixupCommit: 'git/fixupCommit',
  squashCommits: 'git/squashCommits',
  dropCommits: 'git/dropCommits',
  rebasePlan: 'git/rebasePlan',
  interactiveRebase: 'git/interactiveRebase',
  continueOperation: 'git/continueOperation',
  skipOperation: 'git/skipOperation',
  createPatch: 'git/createPatch',
  applyPatch: 'git/applyPatch',
  saveFile: 'git/saveFile',
  pickFolder: 'git/pickFolder',
  compare: 'git/compare',
  worktreeList: 'git/worktreeList',
  worktreeAdd: 'git/worktreeAdd',
  worktreeRemove: 'git/worktreeRemove',
  consoleLog: 'git/consoleLog',
  consoleRun: 'git/consoleRun',
  consoleClear: 'git/consoleClear',
  discardLines: 'git/discardLines',
  discardMany: 'git/discardMany',
  undo: 'git/undo',
  insights: 'git/insights',
  resolveConflict: 'git/resolveConflict',
  cherryPickMany: 'git/cherryPickMany',
  revertMany: 'git/revertMany',
  cherryPickFile: 'git/cherryPickFile',
  revertFile: 'git/revertFile',
  deleteBranches: 'git/deleteBranches',
  addRemote: 'git/addRemote',
  copy: 'git/copy',
  input: 'git/input',
  confirm: 'git/confirm',
  resolveTheme: 'git/resolveTheme',
  updateConfig: 'git/updateConfig',
  openSettings: 'git/openSettings',
  openUrl: 'git/openUrl',
  hosting: 'git/hosting',
  hostingProject: 'git/hostingProject',
  hostingSignIn: 'git/hostingSignIn',
  hostingSignOut: 'git/hostingSignOut',
  reviewCheckout: 'git/reviewCheckout',
  reviewFetch: 'git/reviewFetch',
  pipelineJobs: 'git/pipelineJobs',
} as const;
