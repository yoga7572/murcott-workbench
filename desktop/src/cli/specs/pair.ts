import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const PAIR_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['pair'],
    summary:
      'Pair a phone or another Murcott with the Murcott already running here, without restarting it',
    usage:
      'murcott-shell pair [--mobile [--relay]] [--address <host>] [--grant-desktop-control] [--rotate] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'mobile',
      'relay',
      'address',
      'grant-desktop-control',
      'rotate'
    ],
    notes: [
      'Asks the Murcott running for this profile (desktop app, `murcott-shell serve`, or its service) for a pairing offer. Nothing restarts and existing clients stay connected.',
      'Without --mobile it prints an access link for another Murcott (Settings → Remote Murcott Servers → Add Server). --mobile prints a QR code and link for Murcott Mobile.',
      '--address is the host or IP the client should dial, such as a Tailscale address. Without it Murcott picks this machine’s default LAN address.',
      'The first network pairing makes a loopback-only Murcott listen on every interface, as pairing from the desktop app does. An Murcott started on a fixed address (`murcott-shell serve --bind`, or an SSH-managed server) keeps it; on loopback, phones pair only through --relay or an --address that forwards to it.',
      'Mobile pairing is LAN-only (same network or tailnet) unless --relay is given; Relay needs this host’s Murcott signed in (`murcott-shell auth login`).',
      'An unused offer is reused until --rotate replaces it. After Murcott restarts it can’t be printed again, so a new one is made and the earlier link keeps working until --rotate. Clients that already paired keep their access.',
      'Use `murcott-shell pair devices` to find the device ID and `murcott-shell pair revoke <id>` to remove access.',
      "--grant-desktop-control lets Murcott drive this machine's desktop (murcott-shell computer) for the paired Murcott. Off, Murcott won't do it for the client; anything with a terminal here can. It applies only to an access link, not to a phone.",
      'Paired clients and phones can’t create offers through Murcott, but anything with a terminal here can. Revoking a paired client also revokes links made from terminals it opened.'
    ],
    examples: [
      'murcott-shell pair --mobile',
      'murcott-shell pair --mobile --address 100.64.1.20',
      'murcott-shell pair --address 100.64.1.20',
      'murcott-shell pair --mobile --rotate --json'
    ]
  },
  {
    path: ['pair', 'mobile'],
    summary: 'Open Settings → Mobile in Murcott desktop to show a phone pairing QR code on screen',
    usage: 'murcott-shell pair mobile [target-host] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target-host'],
    positionalArgs: ['target-host'],
    notes: [
      'Asks the running Murcott desktop app to open Settings → Mobile with the chosen host selected and show the QR code on screen.',
      'Pass a saved remote server name or ID as [target-host], or omit it to pair this computer.',
      'Never prints or returns pairing codes, tokens, or QR payloads.'
    ],
    examples: ['murcott-shell pair mobile', 'murcott-shell pair mobile my-server']
  },
  {
    path: ['pair', 'devices'],
    summary: 'List paired devices and access links on this Murcott server',
    usage: 'murcott-shell pair devices [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Run as the user running Murcott on the server. A paired connection cannot manage access.'
    ]
  },
  {
    path: ['pair', 'revoke'],
    summary: 'Revoke access for a device or access link by ID',
    usage: 'murcott-shell pair revoke <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'device-id'],
    positionalArgs: ['device-id'],
    destructive: true,
    notes: [
      'Run as the user running Murcott on the server. Use an ID from `murcott-shell pair devices`.',
      'Revocation immediately disconnects the device and revokes any links it created.'
    ]
  }
]
