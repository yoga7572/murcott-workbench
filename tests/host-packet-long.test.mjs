import test from 'node:test'
import assert from 'node:assert/strict'
import { packetParts } from '../core/host-packet.mjs'
import { PROTOCOL } from '../core/ledger.mjs'

function criteria(requirements,acceptance) {
  const view={protocol:PROTOCOL,viewer:'dev',lines:[],history:[
    {actor:'owner',command:{id:'source',kind:'say',text:'Task'}},
    {actor:'owner',command:{id:'rule',kind:'rule',ref:'source',text:'Task'}}
  ],rule:'rule',revision:1}
  const {text}=packetParts({owner:'owner'},view,{seat:'dev',k:'discussion',ref:'source',spec:JSON.stringify({
    message:'source',requirements,acceptance,worktree:'/fixture',base:null,checks:[],opinion:''
  })})
  return text.split('## Requirements and acceptance criteria\n')[1].split('\n\n## Your role')[0]
}

test('a requirement and an acceptance with the same several lines are stated once',()=>{
  const text='First line\nSecond line'
  assert.equal(criteria([text],[text]),text)
})
test('a requirement that is only the first 200 characters of a longer line stays',()=>{
  const head='A'.repeat(200)
  assert.equal(criteria([head],[head+'B']),head+'\n'+head+'B')
})
// The host passes the whole acceptance for a title it cut itself.
test('a long acceptance standing in for its own cut title is stated once',()=>{
  for(const text of ['x'.repeat(230),'x'.repeat(230)+'\nsecond line'])
    assert.equal(criteria([text],[text]),text)
})
test('of three requirements only the one that repeats an acceptance head is left out',()=>{
  assert.equal(criteria(['Keep the old links','Fix the entry','Log each visit'],
    ['Fix the entry\nin all four places','Nothing else changes']),
  'Keep the old links\nLog each visit\nFix the entry\nin all four places\nNothing else changes')
})
