// Clear the launching terminal’s inherited Murcott identity so test branches depend on fixture env, not which agent launched runner.
// Clear the launching terminal's identity too: macOS /etc/zshrc and /etc/bashrc source /etc/{zsh,bash}rc_$TERM_PROGRAM.
for (const name of [
  'MURCOTT_AGENT_SESSION_ID',
  'MURCOTT_STRUCTURED_SESSION',
  'MURCOTT_WORKTREE_ID',
  'MURCOTT_WORKSPACE_ID',
  'MURCOTT_RUNTIME_SOURCE_ID',
  'MURCOTT_RUNTIME_SOURCE_INCARNATION',
  'MURCOTT_RUNTIME_SOURCE_PROFILE_PATH',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'TERM_SESSION_ID'
]) {
  delete process.env[name]
}
