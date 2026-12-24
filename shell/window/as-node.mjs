// Loaded before the host when Murcott.app runs it: the app's own program is the Node there. What the host
// starts later must not take after it. The path it writes into hooks has to run a script when a CLI calls
// it, not open a window, and git's own hooks may start an Electron of the person's.
if (process.env.MURCOTT_NODE) process.execPath = process.env.MURCOTT_NODE
delete process.env.ELECTRON_RUN_AS_NODE
