/**
 * The managed project output folder (Projects phase 2.2). A project's `outputDir` holds one subfolder
 * per tool that the app owns; finished videos are COPIED in (the app's own data keeps the original).
 */

export type OutputTool = 'create' | 'record' | 'footage' | 'market'

/** the subfolder each tool owns, as the person sees it in Explorer */
export const OUTPUT_FOLDERS: Record<OutputTool, string> = {
  create: 'Create',
  record: 'Record an app',
  footage: 'Edit footage',
  market: 'Market my business'
}

export const OUTPUT_TOOLS = Object.keys(OUTPUT_FOLDERS) as OutputTool[]

/** a small file in every owned subfolder: it tells the app (and the person) the folder is managed by VideoGen Studio */
export const OUTPUT_MARKER = 'VideoGen Studio folder.txt'

/** what is written on a finished record when its video was copied, or could not be */
export interface OutputCopy {
  /** where the copy is (absent when the copy could not be made) */
  path?: string
  at: string
  tool: OutputTool
  workspaceId: string
  /** plain words for the person when the copy could not be made (or was not possible) */
  note?: string
}

/** how the folder looks right now */
export type OutputFolderState = 'none' | 'ok' | 'no-drive' | 'no-folder' | 'not-a-folder'

export type FileLink = 'linked' | 'missing' | 'added'

export interface OutputFileRow {
  /** file name (or the name it used to have, for a missing copy) */
  name: string
  path: string
  sizeBytes?: number
  modifiedAt?: string
  link: FileLink
  /** a missing copy: how to find the record it belongs to (used by Locate) */
  ref?: OutputRecordRef
  /** the record's title, when linked or missing */
  title?: string
}

export interface OutputTab {
  tool: OutputTool
  folder: string
  /** the owned subfolder exists yet */
  exists: boolean
  files: OutputFileRow[]
}

export interface OutputListing {
  workspaceId: string
  outputDir?: string
  state: OutputFolderState
  /** plain words for the person when the folder cannot be used */
  message?: string
  tools: OutputTab[]
}

/** one record that has (or had) a copy in the output folder */
export interface OutputRecordRef {
  tool: OutputTool
  /** create: project id; record/market: run id; footage: `<footage project id>/<edit id>` */
  id: string
}

export const missingFolderMessage = (name: string, drive: boolean): string =>
  drive
    ? `The folder for project “${name}” can’t be found. Is the drive connected?`
    : `The folder for project “${name}” has been moved or deleted, but its drive is there.`

/** the first sentence a person sees on a finished video */
export const savedToLine = (copy: OutputCopy | undefined): string | null => (copy?.path ? `Saved to ${copy.path.replace(/[\\/][^\\/]*$/, '')}` : null)
