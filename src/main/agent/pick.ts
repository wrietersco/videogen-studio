/** Answer a native file/folder picker with paths the agent gave (one picker override at a time). */
let pickLock: Promise<unknown> = Promise.resolve()

export async function withPickedPaths<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const { dialog } = await import('electron')
    const openOrig = dialog.showOpenDialog
    const saveOrig = dialog.showSaveDialog
    const restore = (): void => {
      dialog.showOpenDialog = openOrig
      dialog.showSaveDialog = saveOrig
    }
    // one-shot: the first dialog the handler opens is answered with the agent's paths
    dialog.showOpenDialog = (async () => {
      restore()
      return { canceled: false, filePaths: paths }
    }) as typeof dialog.showOpenDialog
    dialog.showSaveDialog = (async () => {
      restore()
      return { canceled: false, filePath: paths[0] }
    }) as typeof dialog.showSaveDialog
    try {
      return await fn()
    } finally {
      restore()
    }
  }
  const next = pickLock.then(run, run)
  pickLock = next.catch(() => undefined)
  return next
}

