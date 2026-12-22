// The host makes its socket under the home of whoever runs it. A test has its own home.
import { mkdtempSync,rmSync } from 'node:fs'

const home=mkdtempSync('/tmp/mh-')
process.env.HOME=home
process.on('exit',()=>rmSync(home,{recursive:true,force:true}))
