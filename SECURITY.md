# Security and privacy

The demo operates a fictional home in memory. The setup page reads files locally. Neither page needs an account. Hosting these pages can still expose normal web requests to the host.

The custom card runs inside an authenticated Home Assistant dashboard. Treat its JavaScript like any other code with access to that session. Check the source and the downloaded file before installation. Grant the dashboard user only the permissions they need. Restrict physical access to wall tablets. A confirmation tap is no substitute for access control.

Family is optional. Each connected calendar or list can reveal titles, due dates and chore labels on a shared screen. Only bind sources meant for everyone with access. To try the demo, use made-up entries. Resetting the demo clears them from memory.

Keep models and YAML private. Base64 is reversible. Even embedded models are available to anyone who can read the dashboard configuration, including through backups. Files in Home Assistant's www directory are accessible without authentication. Only load models you trust.

Scenes may start playback, switch on lights or operate covers. Map only genuine window coverings to blinds. A lock is optional. Never rely on a dashboard as a safety interlock.

If you build the Android app, keep `~/.config/serrin-app` private and backed up. It holds your household's signing key, and losing it means installed apps can never be updated. The app files hosted under `/local/` can be read without signing in by anyone who can reach your Home Assistant. The app file contains your dashboard address, but no password, signing key or house model. Each household gets its own app ID and key, and the app only installs updates signed with that key.

[Report a vulnerability privately on GitHub](https://github.com/Declan-Watts/serrin/security/advisories/new). A minimal example with fictional names and a generated model is enough. Never post credentials or a real home configuration.
