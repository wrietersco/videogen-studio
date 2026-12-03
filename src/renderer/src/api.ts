/** Typed access to the preload bridge + shared types re-declared for the renderer. */

import { agentFilePath } from './agentPaths'
import type { PipelineEvent } from '../../main/pipeline/orchestrator'
import type { ProjectMeta } from '../../main/store/projectStore'
import type { ProviderId, ModelInfo } from '../../main/providers/types'
import type { PlatformId, StyleFamily, VideoSpec } from '@shared/spec'
import type { UsageEntry, UsageRun, ProjectUsage } from '../../main/usage/meter'
import type { AssetKind, AssetMeta, AssetSource } from '@shared/assets'
import type { StockResult } from '../../main/media/stock'
import type { KeyId, MediaSettings } from '../../main/settings'
import type { ProviderRole, RoleRouting } from '@shared/providerRoles'

import type { UpdateInfo } from '../../main/updater'
import type { EditPlan, EditRecord, FootageBrief, FootageEvent, FootagePariReport, FootageProject, FootageSummary, PlanRequest, PlanResult, UnderstandEstimate } from '@shared/footage'
import type { EnhancedPrompt, PromptSection, PromptTemplate } from '@shared/promptTemplates'
import type { AccountStatus } from '../../main/license/session'
import type { AccessMode } from '../../main/license/access'
import type { EntitlementView, PlanId, Policy } from '@shared/plans'
import type { BrandKitPatch, BrandKitView } from '@shared/brand'
import type { MapSummary } from '@shared/productMapFlows'
import type { ProductMapIssue } from '@shared/productMap'
import type { LiveReport } from '../../main/appRecon/productMap/liveMatch'
import type { AppInput, ReviewBeat, ReviewEdits, RunEvent, RunRecord, SavedApp } from '@shared/appRecording'
import type { DecisionAnswer, PariEvent } from '@shared/agentBrief'
import type { RehearsalAnswer, RehearsalBoard, RehearsalPause } from '@shared/rehearsal'
/** what installing the product-map skill for Claude Code found or did */
export type SkillInstall =
  | { status: 'installed'; path: string; version: number | null }
  | { status: 'identical'; path: string; version: number | null }
  | { status: 'needs-replace'; path: string; installedVersion: number | null; version: number | null }
  | { status: 'replaced'; path: string; version: number | null; backup: string }
export type MapLoad = { ok: true; token: string; fileName: string; summary: MapSummary; warnings: ProductMapIssue[] } | { ok: false; cancelled?: true; fileName: string; errors: ProductMapIssue[]; warnings: ProductMapIssue[] }
export type { AppInput, ReviewBeat, ReviewEdits, RunEvent, RunRecord, SavedApp }
import type { BusinessProfile, MarketEvent, MarketJob, MarketRunRecord, MarketStage, VideoCard } from '@shared/marketing'
import type { FeedbackEntry, FeedbackMode, FeedbackRating } from '@shared/feedback'
import type { Workspace, WorkspacePatch, WorkspaceResult, WorkspaceState } from '@shared/workspace'
import type { OutputListing, OutputRecordRef, OutputTool } from '@shared/output'
export type { Workspace, WorkspacePatch, WorkspaceResult, WorkspaceState }
export type { BusinessProfile, MarketEvent, MarketJob, MarketRunRecord, MarketStage, VideoCard }
import type { RefRole, VideoBrief } from '@shared/spec'

export type { RefRole, VideoBrief }
export type VideoReadView = { ok: true; brief: VideoBrief; thumb: string; name: string } | { ok: false; error: string; cancelled?: boolean }
/** a picture picked for this video: path + the thumbnail and guesses shown on its chip */
export interface InspectedRefView {
  path: string
  name: string
  width: number
  height: number
  alpha: boolean
  suggestedRole: RefRole
  thumb: string
}
export type InspectResultView = { ok: true; item: InspectedRefView } | { ok: false; name: string; error: string }

export type { BrandKitPatch, BrandKitView }
export type BrandResult = { ok: true; kit: BrandKitView } | { ok: false; error: string; cancelled?: boolean }

export type { EntitlementView, PlanId, AccessMode }
export type AccountState = AccountStatus & { mode: AccessMode }
export type AccountResult =
  | { ok: true; status: AccountState }
  | { ok: false; code: string; error: string; devices?: Array<{ id: string; name: string; platform: string; appVersion: string; lastSeenAt: string }> }

import type { MyRequest } from '@shared/requests'
export type { MyRequest }
export type RequestsResult = { ok: true; requests: MyRequest[] } | { ok: false; code: string; error: string }

export type { EditPlan, EditRecord, FootageEvent, FootageProject, FootageSummary, PlanRequest, PlanResult, UnderstandEstimate }
export type { UpdateInfo, EnhancedPrompt, PromptSection, PromptTemplate }
export type { UsageEntry, UsageRun, ProjectUsage, AssetKind, AssetMeta, AssetSource, StockResult, KeyId, MediaSettings }
export type { PipelineEvent, ProjectMeta, ProviderId, ModelInfo, PlatformId, StyleFamily, VideoSpec }
export type { ProviderRole, RoleRouting } from '@shared/providerRoles'
export { ALL_ROLES, PROVIDER_CAPABILITIES, ROLE_LABELS, enforceExclusive, roleOwners, ROLE_PRIORITY } from '@shared/providerRoles'

export interface ProviderStatus {
  id: ProviderId
  label: string
  configured: boolean
  active: boolean
}

export interface SettingsView {
  provider: ProviderId
  /** per-provider model ids; keys are provider ids plus sub-keys like 'openai-image' */
  models: Record<string, string>
  /** which provider may do what (Settings → Who does what) */
  roles: Partial<Record<ProviderId, ProviderRole[]>>
  /** ordered candidates or one owner per role */
  roleMode: RoleRouting
  quality: 'draft' | 'standard' | 'delivery'
  allowGpu: boolean
  craft: 'directed' | 'classic'
  media: MediaSettings
  reuse: 'smart' | 'fresh'
  sharing: 'local' | 'shareable'
  autopilot: boolean
  /** use own provider keys instead of the plan (only when the licence allows it) */
  useOwnKeys: boolean
}

export type Orientation = 'portrait' | 'landscape' | 'square'

export interface GenerateOptionsView {
  prompt: string
  platform: VideoSpec['platform']
  styleHint?: VideoSpec['style']
  durationHintSec?: number
  /** an exact scene grid the person asked for: this many scenes, each this long */
  sceneCount?: number
  sceneSec?: number
  /** the person picked the shape; autopilot may change the app, never the shape */
  shapeLocked?: boolean
  /** make it without AI (free, unlimited, not counted) */
  programmatic?: boolean
  /** brand kit for this video ('' = none) */
  brandKitId?: string
  /** pictures attached to this video, each with the role the person confirmed */
  references?: Array<{ path: string; role: RefRole; note?: string }>
  /** what a reference video taught the app, as confirmed on the Create screen */
  video?: VideoBrief
  /** where the logo goes for this video only (confirmed from the prompt) */
  brandOverride?: { watermark?: 'off' | 'top-left' | 'top-right'; endCard?: boolean }
}

export interface EnhanceRequestView {
  idea: string
  platform?: PlatformId
  styleHint?: StyleFamily
  durationSec?: number
  sections?: PromptSection[]
}

export interface TemplateInputView {
  name: string
  emoji?: string
  sections: PromptSection[]
  platform?: PlatformId
  style?: StyleFamily
  durationSec?: number
}

export interface ProjectView {
  meta: ProjectMeta | null
  spec: VideoSpec | null
  html: string | null
  dir: string | null
  /** live-storyboard captures (data URLs), one per scene when available */
  thumbs: string[]
}

/** one in-flight generation job (gen:jobs) */
export interface JobInfo {
  id: string
  projectId: string | null
  title: string
  kind: 'generate' | 'revise' | 'rerender' | 'resume' | 'library' | 'footage' | 'app-recording'
  startedAt: string
}

/** pipeline events gain the job they belong to */
export type JobEvent = PipelineEvent & { projectId?: string | null; jobId?: string }

declare global {
  interface Window {
    api: {
      windowControls: {
        minimize: () => void
        toggleMaximize: () => void
        close: () => void
      }
      generate: (opts: GenerateOptionsView) => Promise<{ ok: boolean; error?: string; code?: string }>
      /** stop one project's job, or the newest one when no project is given */
      cancel: (projectId?: string) => Promise<boolean>
      enhancePrompt: (req: EnhanceRequestView) => Promise<{ ok: true; result: EnhancedPrompt } | { ok: false; error: string }>
      templates: {
        list: () => Promise<PromptTemplate[]>
        save: (t: TemplateInputView) => Promise<{ ok: true; template: PromptTemplate } | { ok: false; error: string }>
        remove: (id: string) => Promise<boolean>
      }
      busy: () => Promise<boolean>
      jobs: () => Promise<JobInfo[]>
      onEvent: (cb: (event: JobEvent) => void) => () => void
      onJobs: (cb: (jobs: JobInfo[]) => void) => () => void
      onUsage: (cb: (p: { entry: UsageEntry; totalUsd: number; savedUsd: number }) => void) => () => void
      onUsageRun: (cb: (p: { projectId: string; run: UsageRun }) => void) => () => void
      getProjectUsage: (id: string) => Promise<ProjectUsage>
      listProjects: () => Promise<ProjectMeta[]>
      getProject: (id: string) => Promise<ProjectView>
      moveProject: (id: string, workspaceId: string) => Promise<{ ok: true } | { ok: false; error: string }>
      deleteProject: (id: string, removeCopy?: boolean) => Promise<{ ok: boolean; error?: string; assets?: number; files?: number; copyError?: string; trashed?: number }>
      erasedSpend: () => Promise<{ videos: number; totalUsd: number; savedUsd: number; byKind: Record<string, number> }>
      revealProject: (id: string, filePath?: string) => Promise<boolean>
      playProject: (id: string, filePath?: string) => Promise<boolean>
      applyEdit: (projectId: string, spec: VideoSpec) => Promise<{ ok: boolean; error?: string }>
      projectHistory: (id: string) => Promise<Array<{ at: number; title: string; scenes: number; durationSec: number }>>
      historySpec: (id: string, at: number) => Promise<VideoSpec | null>
      rerenderProject: (id: string) => Promise<{ ok: boolean; error?: string }>
      reviseScene: (projectId: string, sceneId: string, feedback: string) => Promise<{ ok: boolean; error?: string }>
      resumeProject: (id: string) => Promise<{ ok: boolean; error?: string }>
      getProjectState: (id: string) => Promise<{
        version: number
        stages: Record<string, { status: string; detail?: string }>
        events: Array<{ at: string; text: string }>
        updatedAt: string
      }>
      listProviders: () => Promise<ProviderStatus[]>
      listModels: (provider: ProviderId) => Promise<ModelInfo[]>
      listImageModels: () => Promise<ModelInfo[]>
      getSettings: () => Promise<SettingsView>
      setSettings: (patch: Partial<SettingsView>) => Promise<boolean>
      hasKey: (provider: KeyId) => Promise<boolean>
      setKey: (provider: KeyId, key: string) => Promise<boolean>
      clearKey: (provider: KeyId) => Promise<boolean>
      keyStatus: () => Promise<Record<KeyId, boolean>>
      effectiveSettings: () => Promise<SettingsView & { mode: AccessMode }>
      account: {
        status: () => Promise<AccountState>
        signUp: (email: string, password: string) => Promise<AccountResult>
        signIn: (email: string, password: string) => Promise<AccountResult>
        signOut: () => Promise<AccountResult>
        /** opens Google sign-in in the system browser; resolves when the person finishes there */
        google: () => Promise<AccountResult>
        cancelGoogle: () => Promise<void>
        /** live plans from the server, null when offline */
        plans: () => Promise<{ plans: Policy['plans']; trial: Policy['trial'] } | null>
        refresh: () => Promise<AccountResult>
        activate: (key: string) => Promise<AccountResult>
        leave: () => Promise<AccountResult>
        removeDevice: (id: string) => Promise<AccountResult>
        resendVerification: () => Promise<{ ok: true } | { ok: false; code: string; error: string }>
        resetPassword: (email: string) => Promise<{ ok: true } | { ok: false; code: string; error: string }>
        /** this account's open requests and unseen outcomes */
        myRequests: () => Promise<RequestsResult>
        /** one click: ask for a plan; replaces any earlier open upgrade request */
        requestUpgrade: (plan: PlanId, seats: number) => Promise<RequestsResult>
        sendMessage: (subject: string, body: string) => Promise<RequestsResult>
        cancelRequest: (id: string) => Promise<RequestsResult>
        dismissRequest: (id: string) => Promise<RequestsResult>
        onChange: (cb: (status: AccountState) => void) => () => void
      }
      update: {
        version: () => Promise<string>
        check: () => Promise<{ ok: true; info: UpdateInfo } | { ok: false; error: string }>
        download: () => Promise<{ ok: true } | { ok: false; error: string }>
        install: () => Promise<{ ok: true } | { ok: false; error: string }>
        openRelease: (url: string) => Promise<void>
        onProgress: (cb: (p: { done: number; total: number }) => void) => () => void
      }
      assets: {
        list: (q?: { kind?: AssetKind; source?: AssetSource; query?: string }) => Promise<AssetMeta[]>
        stats: () => Promise<Record<AssetSource, number> & { total: number; bytes: number }>
        update: (id: string, patch: Partial<Pick<AssetMeta, 'title' | 'tags' | 'sharing' | 'favorite'>>) => Promise<AssetMeta | null>
        remove: (id: string) => Promise<boolean>
        reveal: (id: string) => Promise<boolean>
        upload: (paths?: string[], tags?: string[]) => Promise<{ added: AssetMeta[]; skipped: string[] }>
        generate: (req: { kind: 'image' | 'video' | 'voice' | 'music'; prompt: string; orientation?: Orientation; shots?: string[] }) => Promise<AssetMeta | null>
        exportPack: () => Promise<{ exported: number; folder?: string }>
        importPack: () => Promise<{ imported: number }>
        pathForFile: (f: File) => string
      }
      footage: {
        status: () => Promise<{ projectId: string; kind: 'scan' | 'understand' | 'render' } | null>
        capabilities: () => Promise<{ ai: boolean }>
        list: () => Promise<FootageSummary[]>
        move: (id: string, workspaceId: string) => Promise<{ ok: true } | { ok: false; error: string }>
        get: (id: string) => Promise<FootageProject | null>
        posters: (id: string) => Promise<Record<string, string>>
        pickFolders: () => Promise<string[]>
        pickMusic: () => Promise<string | null>
        create: (name: string, folders: string[]) => Promise<{ ok: true; project: FootageProject } | { ok: false; error: string }>
        addFolders: (id: string, folders: string[]) => Promise<{ ok: true; project: FootageProject } | { ok: false; error: string }>
        removeFolder: (id: string, folder: string) => Promise<{ ok: true; project: FootageProject } | { ok: false; error: string }>
        rename: (id: string, name: string) => Promise<{ ok: true; project: FootageProject } | { ok: false; error: string }>
        scan: (id: string) => Promise<{ ok: boolean; error?: string }>
        understand: (id: string) => Promise<{ ok: boolean; error?: string }>
        estimate: (id: string) => Promise<UnderstandEstimate>
        plan: (id: string, req: PlanRequest) => Promise<{ ok: true; result: PlanResult } | { ok: false; error: string }>
        tighten: (id: string, plan: EditPlan) => Promise<{ ok: true; result: { plan: EditPlan; removedSec: number; thumbs: string[] } } | { ok: false; error: string }>
        render: (id: string, plan: EditPlan, prompt: string) => Promise<{ ok: boolean; error?: string }>
        /** the PARI editing agent: understand → plan → decide → render → review → report */
        run: (id: string, req: PlanRequest) => Promise<{ ok: boolean; error?: string }>
        decide: (answers: DecisionAnswer[] | null) => Promise<boolean>
        instruct: (text: string) => Promise<{ ok: boolean; queued: number; error?: string }>
        pariReport: (id: string) => Promise<FootagePariReport | null>
        setBrief: (id: string, brief: FootageBrief) => Promise<{ ok: true; project: FootageProject } | { ok: false; error: string }>
        setAgentMode: (id: string, mode: 'ask' | 'autopilot') => Promise<{ ok: true; project: FootageProject } | { ok: false; error: string }>
        pickReferences: () => Promise<string[]>
        cancel: () => Promise<boolean>
        removeEdit: (id: string, editId: string, removeCopy?: boolean) => Promise<boolean>
        remove: (id: string) => Promise<{ ok: boolean; error?: string }>
        play: (file: string) => Promise<boolean>
        reveal: (file: string) => Promise<boolean>
        onEvent: (cb: (event: FootageEvent) => void) => () => void
      }
      appRec: {
        state: () => Promise<{ apps: SavedApp[]; runs: RunRecord[]; ai: { available: boolean; reason?: string }; youtube: { ready: boolean; action?: string }; current: { runId: string; appId: string; rehearsal?: { board: RehearsalBoard | null; pause: RehearsalPause | null; phase: 'check' | 'record'; watch: boolean } } | null }>
        save: (app: AppInput) => Promise<{ ok: true; app: SavedApp } | { ok: false; error: string }>
        remove: (id: string) => Promise<{ ok: boolean; error?: string }>
        removeMany: (ids: string[]) => Promise<{ ok: true; removed: number } | { ok: false; error: string }>
        /** copies of flows (settings and sign-in, no videos); the saved route only when asked */
        duplicate: (ids: string[], opts?: { copyRoute?: boolean }) => Promise<{ ok: true; apps: SavedApp[] } | { ok: false; error: string }>
        move: (ids: string[], workspaceId: string) => Promise<{ ok: true; moved: number } | { ok: false; error: string }>
        /** pick a product map (.json) and check it; `testPath` is only honoured when the app runs with test hooks */
        mapOpen: (testPath?: string) => Promise<MapLoad>
        mapLive: (token: string, opts?: { login?: string; signInFrom?: string }) => Promise<{ ok: true; report: LiveReport; signedIn: boolean; login: string | null } | { ok: false; error: string }>
        /** the product-map skill VideoGen hands out: its version and whether Claude Code already has it */
        skillInfo: () => Promise<{ ok: true; version: number | null; files: number; installed: SkillInstall } | { ok: false; error: string }>
        skillInstall: (replace?: boolean) => Promise<{ ok: true; result: SkillInstall } | { ok: false; error: string }>
        /** save the Codex zip; `testPath` is only honoured when the app runs with test hooks */
        skillZip: (testPath?: string) => Promise<{ ok: true; path: string; version: number | null } | { ok: false; cancelled?: boolean; error: string }>
        skillPrompt: (o: { projectName?: string; url?: string }) => Promise<{ ok: true; chars: number; text?: string } | { ok: false; error: string }>
        mapLiveCancel: () => Promise<boolean>
        mapImport: (token: string, opts?: { jobIds?: string[]; signInFrom?: string }) => Promise<{ ok: true; created: number; updated: number; skipped: Array<{ name: string; why: string }>; dropped: Array<{ name: string; steps: string[] }> } | { ok: false; error: string }>
        onMapEvent: (cb: (event: { kind: 'page'; token: string; index: number; total: number; name: string; status: string }) => void) => () => void
        rehearsalAnswer: (pauseId: string, answer: RehearsalAnswer) => Promise<boolean>
        /** Point on the picture of a paused recording (0..1 across and down) */
        rehearsalPoint: (pauseId: string, fx: number, fy: number) => Promise<boolean>
        /** a hint about the paused step, or the new words of a step being changed */
        rehearsalSay: (pauseId: string, text: string) => Promise<boolean>
        /** the person is typing: the pause waits on */
        rehearsalTouch: (pauseId: string) => Promise<boolean>
        /** change a step that has run, while the steps are being checked */
        rehearsalEdit: (stepId: string) => Promise<boolean>
        /** a step a finished video left out, done again with the person; a new video is made */
        reopen: (runId: string, stepId: string) => Promise<{ ok: true; runId: string } | { ok: false; error: string }>
        attach: () => Promise<{ ok: true; document: { name: string; text: string } } | { ok: false; error: string; cancelled?: boolean }>
        start: (id: string, opts?: { reuse?: boolean; watch?: boolean }) => Promise<{ ok: true; runId: string } | { ok: false; error: string }>
        pickStyle: (kind: 'images' | 'video') => Promise<{ ok: true; paths: string[] } | { ok: false; cancelled: true }>
        signInOnce: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>
        takeover: () => Promise<boolean>
        cancel: () => Promise<boolean>
        handoffDone: () => Promise<boolean>
        review: (edits: ReviewEdits | null) => Promise<boolean>
        decide: (answers: DecisionAnswer[] | null) => Promise<boolean>
        play: (runId: string) => Promise<boolean>
        reveal: (runId: string) => Promise<boolean>
        /** a small picture from the finished video (a data URL), or null */
        poster: (runId: string) => Promise<string | null>
        /** the title, text and hashtags to post with a finished video, written for one platform */
        describe: (runId: string, platform: string, custom?: string, extra?: string) => Promise<{ ok: true; description: import('@shared/videoDescription').VideoDescription } | { ok: false; error: string }>
        revealRun: (runId: string) => Promise<boolean>
        runUsage: (runId: string) => Promise<ProjectUsage>
        removeRun: (runId: string, removeCopy?: boolean) => Promise<{ ok: boolean; error?: string; copyError?: string; trashed?: number }>
        /** change a finished video by typing what should be different: the kept recording is edited (words, voice, language, cards, music, colours, parts cut), or, if the change alters what is filmed, the app is recorded again. The earlier video is kept. */
        revise: (runId: string, request: string) => Promise<{ ok: true; runId: string } | { ok: false; error: string }>
        onEvent: (cb: (event: RunEvent | PariEvent) => void) => () => void
      }
      market: {
        state: () => Promise<{ businesses: BusinessProfile[]; runs: MarketRunRecord[]; ai: { available: boolean; reason?: string }; current: { businessId: string; job: MarketJob; runId?: string } | null }>
        save: (domain: string) => Promise<{ ok: true; businessId: string } | { ok: false; error: string }>
        reanalyze: (id: string) => Promise<{ ok: true; businessId: string } | { ok: false; error: string }>
        siteMd: (id: string) => Promise<{ ok: true; md: string } | { ok: false; error: string }>
        updateCard: (businessId: string, cardId: string, patch: Partial<VideoCard>) => Promise<{ ok: true; profile: BusinessProfile } | { ok: false; error: string }>
        addCard: (businessId: string) => Promise<{ ok: true; profile: BusinessProfile } | { ok: false; error: string }>
        removeCard: (businessId: string, cardId: string) => Promise<{ ok: true; profile: BusinessProfile } | { ok: false; error: string }>
        moreIdeas: (businessId: string) => Promise<{ ok: true; profile: BusinessProfile } | { ok: false; error: string }>
        start: (businessId: string, cardId: string) => Promise<{ ok: true; runId: string } | { ok: false; error: string }>
        /** make a finished film again with the changes typed; the earlier film is kept */
        revise: (runId: string, request: string) => Promise<{ ok: true; runId: string } | { ok: false; error: string }>
        cancel: () => Promise<boolean>
        setMode: (businessId: string, mode: 'ask' | 'autopilot') => Promise<{ ok: true; profile: BusinessProfile } | { ok: false; error: string }>
        decide: (answers: DecisionAnswer[] | null) => Promise<boolean>
        play: (runId: string) => Promise<boolean>
        reveal: (runId: string) => Promise<boolean>
        poster: (runId: string) => Promise<string | null>
        runUsage: (runId: string) => Promise<ProjectUsage>
        removeRun: (runId: string, removeCopy?: boolean) => Promise<{ ok: boolean; error?: string; copyError?: string; trashed?: number }>
        remove: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>
        move: (id: string, workspaceId: string) => Promise<{ ok: true } | { ok: false; error: string }>
        onEvent: (cb: (event: MarketEvent) => void) => () => void
      }
      feedback: {
        /** save (or replace) the person's opinion of one finished video, with everything it was made of */
        save: (mode: FeedbackMode, videoId: string, rating: FeedbackRating, reasons: string[], comment: string) => Promise<{ ok: true; entry: FeedbackEntry } | { ok: false; error: string }>
        /** the opinion already saved for this video, to fill the box with (null = none yet) */
        get: (videoId: string) => Promise<FeedbackEntry | null>
      }
      references: {
        /** no paths opens a picker; dropped files pass their paths */
        inspect: (paths?: string[]) => Promise<InspectResultView[]>
        /** a YouTube link is read by the AI; a video file (path, or a picker) is measured here */
        readVideo: (req: { kind: 'youtube'; url: string } | { kind: 'file'; path?: string }) => Promise<VideoReadView>
      }
      /** "Projects" on screen */
      workspace: {
        state: () => Promise<WorkspaceState>
        get: (id: string) => Promise<Workspace | null>
        setActive: (id: string) => Promise<WorkspaceResult>
        /** a new project is also the one switched to */
        create: (name: string) => Promise<WorkspaceResult>
        rename: (id: string, name: string) => Promise<WorkspaceResult>
        update: (id: string, patch: WorkspacePatch) => Promise<WorkspaceResult>
        archive: (id: string) => Promise<WorkspaceResult>
        restore: (id: string) => Promise<WorkspaceResult>
        /** the system's folder chooser; null = closed without choosing */
        pickFolder: (current?: string) => Promise<string | null>
        revealFolder: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>
        onChange: (cb: (state: WorkspaceState) => void) => () => void
      }
      /** the managed project output folder */
      output: {
        list: (workspaceId: string) => Promise<OutputListing | null>
        open: (workspaceId: string, tool?: OutputTool) => Promise<{ ok: true } | { ok: false; error: string }>
        /** show one saved copy in Explorer */
        show: (file: string) => Promise<boolean>
        /** make the project's folder again (only when the person asks, and only on its own drive) */
        recreate: (workspaceId: string) => Promise<{ ok: true } | { ok: false; error: string }>
        /** pick a moved copy again and point its record at it */
        locate: (workspaceId: string, ref: OutputRecordRef) => Promise<{ ok: true } | { ok: false; error?: string; cancelled?: boolean }>
        /** how many copies in the project folder a video has right now */
        copiesFor: (tool: OutputTool, id: string) => Promise<number>
        /** the delete question when copies exist, with the Recycle Bin choice ticked */
        confirmDelete: (message: string, copies: number) => Promise<{ yes: boolean; removeCopy: boolean }>
        onChange: (cb: (listing: OutputListing) => void) => () => void
      }
      brand: {
        list: () => Promise<{ kits: BrandKitView[]; lastUsedId: string }>
        create: (name: string) => Promise<BrandResult>
        update: (id: string, patch: BrandKitPatch) => Promise<BrandResult>
        remove: (id: string) => Promise<boolean>
        /** remember the kit new videos start with ('' = no brand) */
        setLastUsed: (id: string) => Promise<boolean>
        /** no path opens a file picker; a slot replaces just that version */
        setLogo: (id: string, path?: string, slot?: 'onDark' | 'onLight') => Promise<BrandResult>
        removeLogo: (id: string) => Promise<BrandResult>
      }
      agent: {
        /** stop the AI agent that is using the app (disconnects it and turns agent control off) */
        stop: () => Promise<boolean>
        state: () => Promise<AgentAccessState>
        setEnabled: (enabled: boolean) => Promise<AgentAccessState>
        setPort: (port: number) => Promise<AgentAccessState>
        regenerateToken: () => Promise<AgentAccessState>
        codexInstall: () => Promise<CodexInstallOutcome>
        codexRemove: () => Promise<CodexInstallOutcome>
        onChange: (cb: (state: AgentAccessState) => void) => () => void
      }
      stock: {
        search: (kind: AssetKind, query: string, orientation?: Orientation) => Promise<{ results: StockResult[]; errors: string[] }>
        download: (r: StockResult, tags?: string[]) => Promise<AssetMeta>
      }
    }
  }
}

/** Settings → AI agents */
export interface AgentAccessState {
  enabled: boolean
  port: number
  running: boolean
  url: string
  token: string
  error: string
  relayScript: string
  relayCommand: string
  tokenFile: string
  codexToml: string
  codexConfigPath: string
  codexInstalled: boolean
}

export interface CodexInstallOutcome {
  ok: boolean
  path: string
  backup: string
  replaced: boolean
  message: string
  state: AgentAccessState
}

const rawApi = window.api
/** same as window.api, except files an AI agent dropped (which have no OS path) resolve to the path the agent gave */
export const api: typeof rawApi = {
  ...rawApi,
  assets: { ...rawApi.assets, pathForFile: (f: File) => agentFilePath(f) ?? rawApi.assets.pathForFile(f) }
}
