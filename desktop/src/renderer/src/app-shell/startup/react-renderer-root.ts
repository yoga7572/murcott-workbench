import { createRoot, type Root } from 'react-dom/client'

type RendererRootHotData = {
  murcottRendererRoot?: Root
}

export function getOrCreateRendererRoot(
  container: HTMLElement,
  hotData?: RendererRootHotData
): Root {
  const existingRoot = hotData?.murcottRendererRoot
  if (existingRoot) {
    return existingRoot
  }
  const root = createRoot(container)
  if (hotData) {
    hotData.murcottRendererRoot = root
  }
  return root
}
