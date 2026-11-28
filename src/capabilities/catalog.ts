// Tool name and toolset for every public boat API operation, keyed by OpenAPI operationId.
// test/catalog.test.ts fails when the API gains an operation that is neither listed nor excluded.

export const TOOLSETS = [
  "workflows",
  "sandboxes",
  "commands",
  "files",
  "agents",
  "snapshots",
  "account",
  "environments",
  "network",
  "credentials",
  "ci",
  "webhooks",
  "telemetry",
  "api_keys",
  "computer",
] as const;

export type Toolset = (typeof TOOLSETS)[number];

/** What a client loads when it names no toolsets: everyday sandbox work. */
export const DEFAULT_TOOLSETS: readonly Toolset[] = [
  "workflows",
  "sandboxes",
  "commands",
  "files",
  "agents",
  "snapshots",
  "account",
];

interface CatalogEntry {
  name: string;
  toolset: Toolset;
}

export const CATALOG: Readonly<Record<string, CatalogEntry>> = {
  // account
  me: { name: "get_account", toolset: "account" },
  getCallerAddress: { name: "get_caller_address", toolset: "account" },
  limits: { name: "get_limits", toolset: "account" },
  listOrganizations: { name: "list_organizations", toolset: "account" },
  updateOrganization: { name: "update_organization", toolset: "account" },
  setActiveOrganization: {
    name: "set_active_organization",
    toolset: "account",
  },
  getDataRetention: { name: "get_data_retention", toolset: "account" },
  updateDataRetention: { name: "update_data_retention", toolset: "account" },
  getDeletionOperation: { name: "get_deletion_operation", toolset: "account" },
  repos: { name: "list_repos", toolset: "account" },
  selectRepo: { name: "select_repo", toolset: "account" },
  secrets: { name: "list_secrets", toolset: "account" },
  updateSecrets: { name: "update_secrets", toolset: "account" },

  // sandboxes
  sandboxes: { name: "list_sandboxes", toolset: "sandboxes" },
  create: { name: "create_sandbox", toolset: "sandboxes" },
  get: { name: "get_sandbox", toolset: "sandboxes" },
  update: { name: "update_sandbox", toolset: "sandboxes" },
  deleteSandbox: { name: "delete_sandbox", toolset: "sandboxes" },
  stop: { name: "stop_sandbox", toolset: "sandboxes" },
  getStop: { name: "get_stop", toolset: "sandboxes" },
  resume: { name: "resume_sandbox", toolset: "sandboxes" },
  fork: { name: "fork_sandbox", toolset: "sandboxes" },
  recover: { name: "recover_sandbox", toolset: "sandboxes" },
  share: { name: "share_sandbox", toolset: "sandboxes" },
  unshare: { name: "unshare_sandbox", toolset: "sandboxes" },
  usage: { name: "get_sandbox_usage", toolset: "sandboxes" },
  desktop: { name: "open_desktop", toolset: "sandboxes" },
  hostPort: { name: "host_port", toolset: "sandboxes" },
  sshKey: { name: "add_ssh_key", toolset: "sandboxes" },
  artifact: { name: "get_artifact", toolset: "sandboxes" },

  // commands
  command: { name: "run_command", toolset: "commands" },
  commandStatus: { name: "get_command_status", toolset: "commands" },
  stopCommand: { name: "stop_command", toolset: "commands" },
  commandHistory: { name: "list_command_history", toolset: "commands" },
  getCommand: { name: "get_command", toolset: "commands" },
  commandLogs: { name: "get_command_logs", toolset: "commands" },
  processes: { name: "list_processes", toolset: "commands" },

  // files
  readFile: { name: "read_file", toolset: "files" },
  writeFile: { name: "write_file", toolset: "files" },
  deleteFile: { name: "delete_file", toolset: "files" },
  listFiles: { name: "list_files", toolset: "files" },
  getFileInfo: { name: "get_file_info", toolset: "files" },
  searchFiles: { name: "search_files", toolset: "files" },
  findInFiles: { name: "find_in_files", toolset: "files" },
  createFolder: { name: "create_folder", toolset: "files" },
  moveFile: { name: "move_file", toolset: "files" },
  setFilePermissions: { name: "set_file_permissions", toolset: "files" },
  replaceInFiles: { name: "replace_in_files", toolset: "files" },
  createDownloadUrl: { name: "create_download_url", toolset: "files" },
  createUploadUrl: { name: "create_upload_url", toolset: "files" },

  // agents
  prompt: { name: "prompt_agent", toolset: "agents" },
  promptRunStatus: { name: "get_prompt_status", toolset: "agents" },
  conversations: { name: "list_conversations", toolset: "agents" },
  events: { name: "list_events", toolset: "agents" },
  steer: { name: "steer_agent", toolset: "agents" },
  interrupt: { name: "interrupt_agent", toolset: "agents" },

  // snapshots
  listSavedSnapshots: { name: "list_saved_snapshots", toolset: "snapshots" },
  saveSavedSnapshot: { name: "save_snapshot", toolset: "snapshots" },
  getSavedSnapshot: { name: "get_saved_snapshot", toolset: "snapshots" },
  deleteSavedSnapshot: { name: "delete_saved_snapshot", toolset: "snapshots" },
  listSnapshotShares: { name: "list_snapshot_shares", toolset: "snapshots" },
  createSnapshotShare: { name: "create_snapshot_share", toolset: "snapshots" },
  revokeSnapshotShare: { name: "revoke_snapshot_share", toolset: "snapshots" },
  listSnapshots: { name: "list_snapshots", toolset: "snapshots" },
  listSandboxSnapshots: {
    name: "list_sandbox_snapshots",
    toolset: "snapshots",
  },
  getLatestSandboxSnapshot: {
    name: "get_latest_sandbox_snapshot",
    toolset: "snapshots",
  },
  deleteSandboxSnapshots: {
    name: "delete_sandbox_snapshots",
    toolset: "snapshots",
  },
  deleteSnapshot: { name: "delete_snapshot", toolset: "snapshots" },
  getSnapshotTree: { name: "list_snapshot_files", toolset: "snapshots" },
  getSnapshotFile: { name: "read_snapshot_file", toolset: "snapshots" },

  // environments
  environments: { name: "list_environments", toolset: "environments" },
  createEnvironment: { name: "create_environment", toolset: "environments" },
  updateEnvironment: { name: "update_environment", toolset: "environments" },
  deleteEnvironment: { name: "delete_environment", toolset: "environments" },
  upgradeEnvironment: { name: "upgrade_environment", toolset: "environments" },
  setEnvironmentVar: { name: "set_environment_var", toolset: "environments" },
  deleteEnvironmentVar: {
    name: "delete_environment_var",
    toolset: "environments",
  },
  setEnvironmentSecretFile: {
    name: "set_environment_secret_file",
    toolset: "environments",
  },
  deleteEnvironmentSecretFile: {
    name: "delete_environment_secret_file",
    toolset: "environments",
  },
  addEnvironmentRepo: { name: "add_environment_repo", toolset: "environments" },
  deleteEnvironmentRepo: {
    name: "delete_environment_repo",
    toolset: "environments",
  },

  // network
  getNetworkPolicy: { name: "get_network_policy", toolset: "network" },
  setNetworkPolicy: { name: "set_network_policy", toolset: "network" },

  // credentials: AI provider keys, accounts, proxy, and usage
  listCredentialProfiles: {
    name: "list_credential_profiles",
    toolset: "credentials",
  },
  createCredentialProfile: {
    name: "create_credential_profile",
    toolset: "credentials",
  },
  updateCredentialProfile: {
    name: "update_credential_profile",
    toolset: "credentials",
  },
  deleteCredentialProfile: {
    name: "delete_credential_profile",
    toolset: "credentials",
  },
  setCredentialProfileKey: {
    name: "set_credential_key",
    toolset: "credentials",
  },
  deleteCredentialProfileKey: {
    name: "delete_credential_key",
    toolset: "credentials",
  },
  listCredentialAccounts: {
    name: "list_credential_accounts",
    toolset: "credentials",
  },
  addCredentialAccount: {
    name: "add_credential_account",
    toolset: "credentials",
  },
  switchCredentialAccount: {
    name: "switch_credential_account",
    toolset: "credentials",
  },
  deleteCredentialAccount: {
    name: "delete_credential_account",
    toolset: "credentials",
  },
  setCredentialProfileCustomApi: {
    name: "set_custom_api",
    toolset: "credentials",
  },
  deleteCredentialProfileCustomApi: {
    name: "delete_custom_api",
    toolset: "credentials",
  },
  getAiProxy: { name: "get_ai_proxy", toolset: "credentials" },
  updateAiProxy: { name: "update_ai_proxy", toolset: "credentials" },
  getAiUsage: { name: "get_ai_usage", toolset: "credentials" },
  getSandboxAiUsage: { name: "get_sandbox_ai_usage", toolset: "credentials" },
  setSandboxAiAccess: { name: "set_sandbox_ai_access", toolset: "credentials" },

  // ci
  getCiOverview: { name: "get_ci_overview", toolset: "ci" },
  connectCiGithub: { name: "connect_ci_github", toolset: "ci" },
  setCiPublicRepos: { name: "set_ci_public_repos", toolset: "ci" },
  getCiJob: { name: "get_ci_job", toolset: "ci" },
  getCiJobLog: { name: "get_ci_job_log", toolset: "ci" },

  // webhooks
  listWebhooks: { name: "list_webhooks", toolset: "webhooks" },
  createWebhook: { name: "create_webhook", toolset: "webhooks" },
  getWebhook: { name: "get_webhook", toolset: "webhooks" },
  updateWebhook: { name: "update_webhook", toolset: "webhooks" },
  deleteWebhook: { name: "delete_webhook", toolset: "webhooks" },
  rotateWebhookSigningSecret: {
    name: "rotate_webhook_secret",
    toolset: "webhooks",
  },

  // telemetry
  getTelemetry: { name: "get_telemetry", toolset: "telemetry" },
  setTelemetry: { name: "set_telemetry", toolset: "telemetry" },
  deleteTelemetry: { name: "delete_telemetry", toolset: "telemetry" },

  // api_keys: an OAuth token cannot manage API keys, so these work only with an API key.
  apiKeys: { name: "list_api_keys", toolset: "api_keys" },
  createScopedApiKey: { name: "create_scoped_api_key", toolset: "api_keys" },
  revokeApiKey: { name: "revoke_api_key", toolset: "api_keys" },
  rotateApiKey: { name: "rotate_api_key", toolset: "api_keys" },
  apiKeyUsage: { name: "get_api_key_usage", toolset: "api_keys" },
};

/** Operations with no tool, and why. */
export const EXCLUDED: Readonly<Record<string, string>> = {
  attachCommand:
    "streams a running command's output; a tool call returns once, so get_command_status covers it",
  getSnapshotDownload:
    "returns a whole snapshot as a tar archive, too large for a tool result; use list_snapshot_files and read_snapshot_file",
};
