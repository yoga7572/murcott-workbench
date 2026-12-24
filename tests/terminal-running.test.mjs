import test from 'node:test'
import assert from 'node:assert/strict'
import { holdsCli, holdsWork, processes, programsIn } from '../core/terminal/running.mjs'

const LINE = ['/bin/zsh', '-ilc', 'claude "$@"', 'claude']
const p = (pid, ppid, pgid, name) => ({ pid, ppid, pgid, name }), zsh = p(7, 1, 7, '/bin/zsh')
const at = (pid, argv, own = LINE) => ({ alive: true, pid: 7, argv: own, foreground: { pid, name: argv[0], argv } })
const mine = at(7, LINE), agent = { agent: 'claude' }

test('is the CLI still in its terminal', () => {
  for (const [want, why, fact, list] of [
    [true, 'in the shell that started it', mine, [zsh, p(8, 7, 7, 'claude')]],
    [true, 'by its path, with no shell between', at(7, ['/opt/claude'], ['/opt/claude']), [p(7, 1, 7, '/opt/claude')]],
    [true, 'started once more by hand', at(9, ['claude']), [zsh, p(8, 7, 8, '-zsh'), p(9, 8, 9, 'claude')]],
    [true, 'under the name of what runs it', at(9, ['node', '/opt/claude-code/cli.js']), [zsh, p(9, 7, 9, 'node')]],
    [false, 'only its shell is left', mine, [zsh, p(20, 7, 20, 'gitstatusd'), p(21, 1, 21, 'claude')]],
    [false, 'another program is in front', at(9, ['node', 'server.js']), [zsh, p(9, 7, 9, 'node')]],
    [false, 'the terminal is over', { alive: false }, null],
    [null, 'something unknown stands where the CLI would', mine, [zsh, p(8, 7, 7, 'node')]],
    [null, 'no list of processes', mine, null], [null, 'the terminal is not in the list', mine, []],
    [null, 'the backend does not say', { alive: true }, [zsh]], [null, 'the backend does not answer', { alive: null }, [zsh]]
  ]) assert.equal(holdsCli(fact, list), want, why)
})
test('does a program of the person hold the terminal', () => {
  const plain = ['/bin/zsh', '-l']
  for (const [want, why, fact, list, how] of [
    [true, 'a server', at(9, ['node', 'server.js']), null, agent], [true, 'a script', at(9, ['bash', 'deploy.sh']), null, agent],
    [false, 'a shell at its prompt', at(9, ['-zsh']), null, agent], [false, 'a shell at its prompt', at(9, ['/bin/zsh', '-il']), null, agent],
    [false, 'its own shell alone', mine, [zsh], agent], [false, 'the CLI on its way out', mine, [zsh, p(8, 7, 7, 'claude')], agent],
    [true, 'in the group of its shell', mine, [zsh, p(8, 7, 7, 'vim')], agent], [null, 'no list', mine, null, agent],
    [false, 'a split shell at rest', at(7, ['-zsh'], plain), null], [true, 'a split shell with a server', at(9, ['node'], plain), null],
    [true, 'a shell that became something else', at(7, ['vim'], plain), null],
    [false, 'over', { alive: false }, null], [null, 'the backend does not say', { alive: true }, [zsh]]
  ]) assert.equal(holdsWork(fact, list, how), want, why)
})
test('the names of the programs in a terminal, and never what they were started with', () => {
  const plain = ['/bin/zsh', '-l'], shell = p(7, 1, 7, '-zsh')
  for (const [want, why, fact, list] of [
    [['claude'], 'the CLI in the shell that started it', mine, [zsh, p(8, 7, 7, 'claude')]],
    [['node'], 'a server', at(9, ['node', 'server.js', '--key=k'], plain), [shell, p(9, 7, 9, '/usr/bin/node')]],
    [['npm', 'node'], 'one that wrote its own title', at(9, ['npm'], plain), [shell, p(9, 7, 9, 'npm run dev --token=a/secret'), p(10, 9, 9, 'node')]],
    [['redis-server'], 'a path with something behind it', at(9, ['x'], plain), [shell, p(9, 7, 9, '/none/redis-server 127.0.0.1:6379/pass')]],
    [['bash'], 'a script', at(9, ['bash', 'deploy.sh', 'pass'], plain), [shell, p(9, 7, 9, 'bash')]],
    [[], 'a shell at its prompt', at(7, ['-zsh'], plain), [shell, p(20, 7, 20, 'gitstatusd')]],
    [[], 'the terminal is over', { alive: false }, null],
    [null, 'no list', mine, null], [null, 'it left in between', at(9, ['node'], plain), [shell]],
    [null, 'the backend does not say', { alive: true }, [zsh]], [null, 'the backend does not answer', { alive: null }, [zsh]]
  ]) assert.deepEqual(programsIn(fact, list), want, why)
})
test('the processes of this machine, this one among them', async () => {
  const own = (await processes()).find(p => p.pid === process.pid)
  assert.deepEqual([own.ppid, typeof own.pgid, typeof own.name], [process.ppid, 'number', 'string'])
})
