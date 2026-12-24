import { createHash } from 'node:crypto'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import {
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { MURCOTTD_LOCK_FILE_NAME } from '../../murcottd/instance-lock/murcottd-instance-lock'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  MURCOTTD_READINESS_FILENAME,
  MURCOTTD_READINESS_MAX_BYTES
} from './murcottd-remote-host-support'
import { posixSlotLaunchGuardCommands } from './murcottd-remote-pid-marker'
import { selectMurcottdSlotRuntimeCommand } from './murcottd-remote-runtime'

const GUARD_SHARED_SHELL_NAMES = new Set(
  (
    'murcottd_pid murcottd_ldir murcottd_llock murcottd_login_umask murcottd_lboot murcottd_lmid murcottd_data_boot ' +
    'murcottd_dbt murcottd_pbt murcottd_dbb murcottd_flk murcottd_fin_boot murcottd_inst_lock murcottd_meta_file murcottd_rfile ' +
    'murcottd_lock_claim murcottd_guard_abort murcottd_wstep murcottd_ticket murcottd_spid murcottd_alive murcottd_args ' +
    'murcottd_matches_slot murcottd_runtime murcottd_runtime_flags murcottd_wait_exec ' +
    'murcottd_sd murcottd_ud murcottd_pick_rt murcottd_legacy_rt'
  ).split(' ')
)

/** Shortens guard-internal `murcottd_*` shell identifiers at emit time so WSL launches stay well within Windows command budgets. */
export function compactPosixGuardShell(parts: readonly string[]): string {
  const map = new Map<string, string>()
  let idx = 0
  return parts.join(' ').replace(/(?<![/.])\bmurcottd_[a-z0-9_]+\b/gu, (name) => {
    if (GUARD_SHARED_SHELL_NAMES.has(name)) {
      return name
    }
    const existing = map.get(name)
    if (existing) {
      return existing
    }
    const short = `_o${idx++}`
    map.set(name, short)
    return short
  })
}

const CROSS_NS_HELLO =
  '{"type":"e2ee_hello","v":2,"clientPublicKeyB64":"CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","clientNonceB64":"AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=","capabilities":{"framing":[2],"payloadKinds":["text","binary"]},"context":{"protocol":"murcott-mobile-e2ee","initiator":"mobile","responder":"desktop","transport":"direct"}}'

const CROSS_NS_NODE_SOCKET_PROBE =
  '(()=>{const fs=require("node:fs"),net=require("node:net"),pt=require("node:path"),[m,l,rf]=process.argv.slice(-3),' +
  'E=(v)=>{console.log(v);process.exit(0)},X=(p)=>fs.existsSync(p);' +
  'let s="",w="",kp="";try{if(fs.statSync(m).size<=65536){const d=JSON.parse(fs.readFileSync(m,"utf8"));' +
  'const ts=Array.isArray(d.transports)?d.transports:(d.transport?[d.transport]:[]);' +
  'const u=ts.find((t)=>t&&t.kind==="unix"&&typeof t.endpoint==="string");s=u?u.endpoint:"";' +
  'const wt=ts.find((t)=>t&&t.kind==="websocket"&&typeof t.endpoint==="string");w=wt?wt.endpoint:"";}}catch{}' +
  `try{const kf=pt.join(pt.dirname(m),${JSON.stringify(E2EE_KEYPAIR_FILENAME)});if(fs.statSync(kf).size<=65536){const k=JSON.parse(fs.readFileSync(kf,"utf8"));if(typeof k.publicKeyB64==="string")kp=k.publicKeyB64;}}catch{}` +
  `if(!s&&!w&&!X(l)&&rf){try{const st=fs.statSync(rf);if(st.size>0&&st.size<=${MURCOTTD_READINESS_MAX_BYTES}){for(const ln of fs.readFileSync(rf,"utf8").split(/\\r?\\n/)){if(ln.includes("murcott_server_ready")){const j=JSON.parse(ln);if(typeof j.boundEndpoint==="string"){w=j.boundEndpoint;break;}}}}}catch{}}` +
  `const hp=Buffer.from(${JSON.stringify(CROSS_NS_HELLO)}),wf=Buffer.concat([Buffer.from([0x81,0xfe,hp.length>>8,hp.length&255,0,0,0,0]),hp]);` +
  'function tcp(er){try{const u=new URL(w);if(u.protocol!=="ws:")return false;' +
  'const h=u.hostname.replace(/^\\[|\\]$/g,""),p=Number(u.port||80);let buf=Buffer.alloc(0),sent=false,fin=false;' +
  'const done=(v)=>{if(!fin){fin=true;clearTimeout(tm);t.destroy();E(v);}};' +
  'const t=net.createConnection({host:h,port:p});const tm=setTimeout(()=>done("UNKNOWN"),1000);t.setTimeout(1000);' +
  't.on("connect",()=>{t.write(`GET / HTTP/1.1\\r\\nHost: ${u.host}\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n`);});' +
  't.on("data",(ch)=>{buf=Buffer.concat([buf,ch]);if(buf.length>8192)return done("UNKNOWN");' +
  'if(buf.length>=5&&!buf.subarray(0,5).toString("latin1").startsWith("HTTP/"))return done(er);' +
  'const i=buf.indexOf("\\r\\n\\r\\n");if(i<0)return;' +
  'const st=buf.subarray(0,i).toString("latin1");if(!/^HTTP\\/1\\.1 101\\b/i.test(st))return done(/^HTTP\\/1\\.[01] (?:[23]\\d\\d|40[1345])\\b/i.test(st)?er:"UNKNOWN");' +
  'if(!sent){sent=true;t.write(wf);}' +
  'const b=buf.subarray(i+4);if(b.length<2)return;' +
  'let ln=b[1]&127,o=2;if(ln===126){if(b.length<4)return;ln=(b[2]<<8)|b[3];o=4;}else if(ln===127)return done("UNKNOWN");' +
  'if(b.length<o+ln)return;const f=b.subarray(o,o+ln).toString("utf8");' +
  'if((b[0]&15)===8)return done(f.includes("Invalid e2ee_hello")?"BUSY":"UNKNOWN");' +
  'try{const j=JSON.parse(f);done(j&&j.type==="e2ee_ready"?(!kp||j.desktopPublicKeyB64===kp?"BUSY":typeof j.desktopPublicKeyB64==="string"?er:"UNKNOWN"):"UNKNOWN");}catch{done("UNKNOWN");}});' +
  't.on("end",()=>done("UNKNOWN"));t.on("close",()=>done("UNKNOWN"));t.on("timeout",()=>done("UNKNOWN"));' +
  't.on("error",(te)=>done(te&&te.code==="ECONNREFUSED"?er:"UNKNOWN"));return true;}catch{return false;}}' +
  'if(!s){if(w&&tcp(X(l)?"MISSING_SOCK":"CLEAN"))return;E(X(l)||X(m)?"BAD_META":"CLEAN");}' +
  'const c=net.createConnection(s);c.setTimeout(1000);' +
  'c.on("connect",()=>{c.destroy();E("BUSY");});c.on("timeout",()=>{c.destroy();E("UNKNOWN");});' +
  'c.on("error",(e)=>{if(e&&e.code==="ECONNREFUSED"){if(w&&tcp("REFUSED"))return;E("REFUSED");}' +
  'if(e&&e.code==="ENOENT"){const er=X(l)?"MISSING_SOCK":"CLEAN";if(w&&tcp(er))return;E(er);}E("UNKNOWN");});})();'

/** Probes the shared Unix/WebSocket runtime across PID namespaces: prints REFUSED, MISSING_SOCK, CLEAN, BAD_META, BUSY, or UNKNOWN. */
export function posixCrossNamespaceDeadProbeCommand(
  host: RemoteHostPlatform,
  userDataDir: string,
  remoteInstallDir: string,
  legacyNodePath = '',
  options: { useSlotRuntimeFn?: string; useDataDirVar?: string; useReadinessVar?: string } = {}
): string {
  const metaPath = options.useDataDirVar
    ? `"$${options.useDataDirVar}/${PRIMARY_RUNTIME_METADATA_FILE}"`
    : quotePosixShell(joinRemotePath(host, userDataDir, PRIMARY_RUNTIME_METADATA_FILE))
  const lockPath = options.useDataDirVar
    ? `"$${options.useDataDirVar}/${MURCOTTD_LOCK_FILE_NAME}"`
    : quotePosixShell(joinRemotePath(host, userDataDir, MURCOTTD_LOCK_FILE_NAME))
  const readinessPath = options.useReadinessVar ? `"$${options.useReadinessVar}"` : '""'
  const nodeProbe = quotePosixShell(CROSS_NS_NODE_SOCKET_PROBE)
  const selectRt =
    options.useSlotRuntimeFn ??
    selectMurcottdSlotRuntimeCommand(host, remoteInstallDir, legacyNodePath)
  const slotProbe =
    `{ unset BUN_OPTIONS BUN_BE_BUN; ${selectRt} && ` +
    'if [ -f "$(dirname "$murcottd_runtime")/.aot" ] && [ "$(cat "$(dirname "$murcottd_runtime")/.aot" 2>/dev/null)" = "1" ]; then ' +
    '"$murcottd_runtime" --murcott-internal-child cross-ns-socket-probe "$murcottd_np_m" "$murcottd_np_l" "$murcottd_np_r" || ' +
    '{ murcottd_np_f="${murcottd_llock:-$(dirname "$murcottd_np_m")/.murcottd-probe}.p.$$.cjs"; trap \'rm -f "$murcottd_np_f" 2>/dev/null\' EXIT; printf "%s" "$murcottd_np_js" > "$murcottd_np_f" 2>/dev/null && ' +
    '"$murcottd_runtime" --murcott-internal-child run-script "$murcottd_np_f" "$murcottd_np_m" "$murcottd_np_l" "$murcottd_np_r"; }; ' +
    'else BUN_BE_BUN=1 "$murcottd_runtime" -e "$murcottd_np_js" "$murcottd_np_m" "$murcottd_np_l" "$murcottd_np_r"; fi; }'
  return (
    `murcottd_np_m=${metaPath}; murcottd_np_l=${lockPath}; murcottd_np_r=${readinessPath}; ` +
    'if [ ! -e "$murcottd_np_l" ] && [ ! -e "$murcottd_np_m" ] && { [ -z "$murcottd_np_r" ] || [ ! -s "$murcottd_np_r" ]; }; then echo CLEAN; ' +
    `else murcottd_np_js=${nodeProbe}; murcottd_np_res=; ` +
    `murcottd_np_res=$( ( ${slotProbe} ) 2>/dev/null ) || murcottd_np_res=; ` +
    'if [ -z "$murcottd_np_res" ] && command -v node >/dev/null 2>&1; then murcottd_np_res=$(node -e "$murcottd_np_js" "$murcottd_np_m" "$murcottd_np_l" "$murcottd_np_r" 2>/dev/null) || murcottd_np_res=; fi; ' +
    'echo "${murcottd_np_res:-UNKNOWN}"; fi'
  )
}

/** Builds the compacted slot launch guard bound to `$murcottd_sd`, `$murcottd_ud`, `$murcottd_pid`, and `murcottd_pick_rt`. */
export function buildCompactSlotLaunchGuard(
  host: RemoteHostPlatform,
  spec: { remoteInstallDir: string; userDataDir: string; nodePath: string }
): string {
  const slotBootTag = createHash('sha256').update(spec.remoteInstallDir).digest('hex').slice(0, 16)
  const compacted = compactPosixGuardShell(
    posixSlotLaunchGuardCommands({
      host,
      lockPath: '"$murcottd_sd/.murcottd-launch.lock"',
      pidFile: '"$murcottd_pid"',
      readinessFile: `"$murcottd_sd/${MURCOTTD_READINESS_FILENAME}"`,
      slotBootTag,
      crossNsProbe: posixCrossNamespaceDeadProbeCommand(
        host,
        spec.userDataDir,
        spec.remoteInstallDir,
        spec.nodePath,
        {
          useSlotRuntimeFn: 'murcottd_pick_rt',
          useDataDirVar: 'murcottd_ud',
          useReadinessVar: 'murcottd_rfile'
        }
      ),
      launcher: `"$murcottd_sd/${MURCOTTD_LAUNCHER_FILENAME}"`,
      server: `"$murcottd_sd/${MURCOTTD_SERVER_ENTRY_FILENAME}"`,
      standalone: `"$murcottd_sd/${MURCOTTD_STANDALONE_POSIX_EXECUTABLE}"`
    })
  )
  return `murcottd_legacy_rt=${quotePosixShell(spec.nodePath)}; ${compacted}`
}
