// A reply stays attached to its original post in the transcript. What a member
// is told next follows delivery order instead. A clock cannot break that tie:
// several replies can arrive in one millisecond or after a clock adjustment.
export function quotedHistory(db, store, fit) {
  db.exec(`CREATE TABLE IF NOT EXISTS room_reply_marks (
    serial INTEGER PRIMARY KEY, operation TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL,
    thread TEXT NOT NULL, session TEXT NOT NULL, after_post INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS room_reply_recent ON room_reply_marks(group_id,thread,serial);
  CREATE INDEX IF NOT EXISTS room_reply_member ON room_reply_marks(group_id,thread,session,serial);
  CREATE TRIGGER IF NOT EXISTS room_reply_cleanup AFTER DELETE ON bot_groups BEGIN
    DELETE FROM room_reply_marks WHERE group_id=OLD.id;
  END;`)
  const insert = db.prepare(`INSERT INTO room_reply_marks(operation,group_id,thread,session,after_post)
    VALUES(?,?,?,?,?)`)
  const last = db.prepare(`SELECT serial,after_post FROM room_reply_marks
    WHERE group_id=? AND thread=? AND session=? ORDER BY serial DESC LIMIT 1`)
  const recent = db.prepare(`SELECT serial,after_post,operation FROM room_reply_marks
    WHERE group_id=? AND thread=? ORDER BY serial DESC LIMIT 40`)

  function mark(post, turn, after) {
    insert.run(turn.operationId, post.groupId, post.threadId ?? '', turn.sessionId, after)
  }

  // Read the bounded window once for the entire audience. The index holds ids
  // and positions only; text always comes from the room's canonical post.
  function prepare(groupId, threadId) {
    const history = store.roomMessages(groupId, threadId, 40)
    const marks = recent.all(groupId, threadId ?? '')
    const lines = [], unconfirmed = new Map(), known = new Set()
    const replies = new Map()
    for (const post of history) {
      if (post.command) continue
      lines.push({ after: post.sequence, serial: 0, author: post.author, text: post.text })
      for (const turn of post.turns) {
        if (turn.mailbox || turn.error || turn.revoked) continue
        if (turn.reply) replies.set(turn.operationId, { post, turn })
        // An admitted message still in flight should not quote its own input
        // again. This also preserves the old boundary for pre-index histories.
        if (store.pendingContext(turn.operationId) === null)
          unconfirmed.set(turn.sessionId, post.sequence)
      }
    }
    function add(turn, after, serial) {
      if (!turn?.reply || turn.mailbox || turn.error || turn.revoked) return
      lines.push({ after, serial, author: { kind:'bot', id:turn.botId, name:turn.botName }, text:turn.reply })
    }
    for (const row of marks) {
      known.add(row.operation)
      const post = replies.get(row.operation)?.post ?? store.operationMessage(row.operation)
      if (post?.groupId !== groupId || post.threadId !== threadId || post.command) continue
      add(post.turns.find(t => t.operationId === row.operation), row.after_post, row.serial)
    }
    // Replies written by earlier versions have no arrival evidence. Keep
    // their original post order; never invent a later receipt for them.
    if (marks.length < 40) for (const [op, { post, turn }] of replies)
      if (!known.has(op)) add(turn, post.sequence, 0)
    lines.sort((a,b) => a.after - b.after || a.serial - b.serial)
    return member => {
      const boundary = last.get(groupId, threadId ?? '', member.sessionId)
      const asked = unconfirmed.get(member.sessionId) ?? 0
      const visible = lines.filter(row => {
        if (row.author.kind === 'bot' && row.author.id === member.botId) return false
        if (row.after < asked || (row.after === asked && !row.serial && row.author.kind === 'owner')) return false
        return !boundary || row.after > boundary.after_post ||
          (row.after === boundary.after_post && row.serial > boundary.serial)
      })
      return fit(visible.slice(-40).map(({ author, text }) => ({ author, text })))
    }
  }
  return { mark, prepare }
}
