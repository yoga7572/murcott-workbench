export function scope(places,w) {
  if(w===undefined) return places
  if(w?.kind==='workspace' && typeof w.worktreeId==='string' && w.worktreeId.length>0 && w.worktreeId.length<=8192) return places.filter(p=>p.id===w.worktreeId)
  // A repository is one project here. Only compare keys derived from a registered repository.
  if(w?.kind==='project' && typeof w.projectKey==='string' && w.projectKey.length>0 && w.projectKey.length<=1024) {
    const matches = places.filter(p=>p.repoId &&
    (w.projectKey === (p.repoId.startsWith('repo:') ? p.repoId : 'project:'+p.repoId) || w.projectKey === 'repo:'+p.repoId))
    return new Set(matches.map(p=>p.repoId)).size === 1 ? matches : []
  }
  return []
}
