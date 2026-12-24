import { describe, expect, it } from 'vitest'
import { prepareMcpCommandLaunch } from './mcp-command-launch'

describe('prepareMcpCommandLaunch MURCOTT_USER_DATA_PATH boundary', () => {
  it('preserves MURCOTT_USER_DATA_PATH only for opted-in structured-session launches', () => {
    const server = { command: process.execPath, args: ['server.js'], env: {} }
    const sealedBase = {
      MURCOTT_STRUCTURED_SESSION: '1',
      MURCOTT_AGENT_SESSION_ID: 'chat-1',
      MURCOTT_USER_DATA_PATH: '/custom/murcott-profile',
      ELECTRON_RUN_AS_NODE: '1',
      MURCOTT_MCP_STDIO_TARGET: '{"command":"node"}'
    }

    const bridged = prepareMcpCommandLaunch(server, process.cwd(), {
      platform: 'linux',
      baseEnv: sealedBase,
      preserveUserDataPath: true
    })
    expect(bridged.env.MURCOTT_USER_DATA_PATH).toBe('/custom/murcott-profile')
    expect(bridged.env.MURCOTT_AGENT_SESSION_ID).toBe('chat-1')
    expect(bridged.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(bridged.env.MURCOTT_MCP_STDIO_TARGET).toBeUndefined()

    // Default callers (murcott-shell mcp connect / exec) and non-structured shells still strip it.
    expect(
      prepareMcpCommandLaunch(server, process.cwd(), { platform: 'linux', baseEnv: sealedBase }).env
        .MURCOTT_USER_DATA_PATH
    ).toBeUndefined()
    expect(
      prepareMcpCommandLaunch(server, process.cwd(), {
        platform: 'linux',
        baseEnv: {
          MURCOTT_USER_DATA_PATH: '/custom/murcott-profile',
          MURCOTT_STRUCTURED_SESSION: ''
        },
        preserveUserDataPath: true
      }).env.MURCOTT_USER_DATA_PATH
    ).toBeUndefined()
  })

  it('matches structured marker and MURCOTT_USER_DATA_PATH case-insensitively on Windows', () => {
    const server = { command: 'C:\\node\\node.exe', args: ['server.js'], env: {} }
    const winBase = {
      murcott_structured_session: '1',
      murcott_user_data_path: 'C:\\Users\\alice\\AppData\\Roaming\\murcott-shell-dev',
      murcott_mcp_stdio_target_0: 'chunk'
    }

    const kept = prepareMcpCommandLaunch(server, 'C:\\work', {
      platform: 'win32',
      baseEnv: winBase,
      preserveUserDataPath: true
    })
    expect(kept.env.murcott_user_data_path).toBe(
      'C:\\Users\\alice\\AppData\\Roaming\\murcott-shell-dev'
    )
    expect(kept.env.murcott_mcp_stdio_target_0).toBeUndefined()

    const overridden = prepareMcpCommandLaunch(
      { ...server, env: { MURCOTT_USER_DATA_PATH: 'C:\\explicit\\profile' } },
      'C:\\work',
      { platform: 'win32', baseEnv: winBase, preserveUserDataPath: true }
    )
    expect(overridden.env.MURCOTT_USER_DATA_PATH).toBe('C:\\explicit\\profile')
    expect(overridden.env.murcott_user_data_path).toBeUndefined()
  })
})
