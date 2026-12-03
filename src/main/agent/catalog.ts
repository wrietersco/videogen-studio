import { z, type ZodRawShape } from 'zod'
import type { Safety } from './types'

/**
 * Every ipcMain.handle channel of the app, as something an AI agent can use.
 * Rule: a channel is either a tool, or explicitly human-only with a reason.
 * (tests/agentParity.test.ts fails when a channel is missing here.)
 *
 * The keys of `shape` are the handler's positional arguments, in order.
 */
export interface ChannelSpec {
  channel: string
  /** tool name, snake_case */
  name: string
  description: string
  safety: Safety
  /** arguments by name; their ORDER is the handler's argument order */
  shape: ZodRawShape
  /** why the person must do this themselves (safety 'human_only') */
  reason?: string
  /** for `confirm` tools: the question shown to the person */
  ask?: (args: Record<string, unknown>) => string
  /**
   * the handler opens a native file/folder picker: the agent passes the
   * choice as `paths` and the picker answers with it
   */
  pick?: { kind: 'open' | 'save'; what: string; max?: number }
}

const str = (d?: string) => (d ? z.string().describe(d) : z.string())
const id = (what: string) => z.string().describe(`id of the ${what}`)
const opt = <T extends z.ZodTypeAny>(t: T) => t.optional()
const any = (d: string) => z.any().describe(d)
const platform = z.enum(['tiktok', 'youtube', 'youtube-shorts', 'instagram-reels', 'instagram-feed', 'facebook-feed', 'square'])
const style = z.enum(['social', 'explainer', 'motion3d', 'cinematic', 'documentary', 'flat2d'])
const paths = (d: string) => z.array(z.string()).describe(d)
const noArgs: ZodRawShape = {}

const spec = (channel: string, name: string, description: string, shape: ZodRawShape = noArgs, extra: Partial<ChannelSpec> = {}): ChannelSpec => ({
  channel,
  name,
  description,
  safety: 'open',
  shape,
  ...extra
})
const human = (channel: string, name: string, reason: string): ChannelSpec => ({ channel, name, description: reason, safety: 'human_only', shape: noArgs, reason })
const confirm = (channel: string, name: string, description: string, shape: ZodRawShape, ask: (a: Record<string, unknown>) => string): ChannelSpec => ({
  channel,
  name,
  description: `${description} The person is asked to Allow or Deny in the app first; the answer comes back to you.`,
  safety: 'confirm',
  shape,
  ask
})

export const CHANNELS: ChannelSpec[] = [
  // ---------------------------------------------------------------- app + updates
  spec('update:version', 'app_version', 'The installed VideoGen Studio version.'),
  spec('update:check', 'update_check', 'Check whether a newer version of the app is available.'),
  spec('update:download', 'update_download', 'Download the newer version of the app (after update_check found one).'),
  confirm('update:install', 'update_install', 'Close the app and install the downloaded update. This restarts the app and ends this connection.', noArgs, () => 'An AI agent wants to restart VideoGen Studio to install the update.'),
  spec('update:openRelease', 'update_open_release', 'Open the release page of this app (only github.com release pages of the app are allowed).', { url: str('release page address') }),

  // ---------------------------------------------------------------- settings
  spec('settings:get', 'settings_get', 'Current app settings (provider, models, quality, media engines, roles…). Secret keys are never included.'),
  spec('settings:effective', 'settings_effective', "What actually runs after the plan's limits, plus the mode (plan / programmatic / own-keys). Use this to know what is available and locked."),
  spec(
    'settings:set',
    'settings_set',
    'Change app settings. Pass only the fields to change in `patch`: provider, models (map), roles, roleMode (order|exclusive), quality (draft|standard|delivery), allowGpu, craft (directed|classic), media {image,voice,music,video}, reuse (smart|fresh), sharing (local|shareable), autopilot, useOwnKeys. Settings about AI-agent access can not be changed here.',
    { patch: any('object with the settings fields to change') }
  ),
  spec('settings:hasKey', 'settings_has_key', 'Whether a provider key is stored (never the key itself). provider: openai|anthropic|gemini|deepseek|elevenlabs|pexels|pixabay.', { provider: str() }),
  spec('settings:keyStatus', 'settings_key_status', 'Which provider keys are stored, as yes/no flags.'),
  human('settings:setKey', 'settings_set_key', 'Entering a provider API key is done by the person in Settings.'),
  human('settings:clearKey', 'settings_clear_key', 'Removing a provider API key is done by the person in Settings.'),
  spec('providers:list', 'providers_list', 'The AI providers the app knows, what each can do and whether it is ready.'),
  spec('providers:models', 'providers_models', 'The models one provider offers (provider: openai|anthropic|gemini|deepseek|mock).', { provider: str() }),
  spec('providers:image-models', 'providers_image_models', 'The image models available from OpenAI.'),

  // ---------------------------------------------------------------- account (mostly the person only)
  spec('account:status', 'account_status', 'Whether the person is signed in, their plan, allowance, credits and licence state.'),
  spec('account:plans', 'account_plans', 'The plans on offer, with prices and allowances.'),
  spec('account:refresh', 'account_refresh', 'Re-read the plan and allowance from the server.'),
  spec('account:myRequests', 'account_my_requests', "The person's upgrade requests and messages to the team, with their state."),
  human('account:signUp', 'account_sign_up', 'Creating an account (email + password) is done by the person.'),
  human('account:signIn', 'account_sign_in', 'Signing in with a password is done by the person.'),
  human('account:google', 'account_google', 'Signing in with Google is done by the person.'),
  human('account:cancelGoogle', 'account_cancel_google', "Part of the person's own Google sign-in."),
  human('account:signOut', 'account_sign_out', 'Signing out is done by the person.'),
  human('account:activate', 'account_activate', 'Entering a licence key is done by the person.'),
  human('account:leave', 'account_leave', 'Leaving a team licence is done by the person.'),
  human('account:removeDevice', 'account_remove_device', 'Removing a device from the licence is done by the person.'),
  human('account:resendVerification', 'account_resend_verification', 'Account e-mail steps are done by the person.'),
  human('account:resetPassword', 'account_reset_password', 'Password reset is done by the person.'),
  human('account:requestUpgrade', 'account_request_upgrade', 'Anything involving payment or a plan change is done by the person.'),
  human('account:sendMessage', 'account_send_message', 'Messages to the team are sent by the person.'),
  human('account:cancelRequest', 'account_cancel_request', "Changing the person's requests is done by the person."),
  human('account:dismissRequest', 'account_dismiss_request', "Changing the person's requests is done by the person."),

  // ---------------------------------------------------------------- AI-agent access itself
  human('agent:state', 'agent_state', 'Managing AI-agent access is done by the person in Settings.'),
  human('agent:setEnabled', 'agent_set_enabled', 'Turning AI-agent access on or off is done by the person.'),
  human('agent:setPort', 'agent_set_port', 'The AI-agent address is changed by the person.'),
  human('agent:codexInstall', 'agent_codex_install', 'Writing the ChatGPT desktop / Codex config file is done by the person in Settings.'),
  human('agent:codexRemove', 'agent_codex_remove', 'Removing the ChatGPT desktop / Codex entry is done by the person in Settings.'),
  human('agent:stop', 'agent_stop', 'The Stop button in the banner is for the person.'),
  human('agent:regenerateToken', 'agent_regenerate_token', 'The AI-agent token is changed by the person.'),

  // ---------------------------------------------------------------- creating videos
  spec(
    'gen:generate',
    'video_create',
    'Start making a video from a prompt (the Create tab). Returns {ok:true} at once; the video is made in the background — follow it with get_events / wait_for_job, then project_get. Uses the same plan, credits and money guard as the person; with the mock provider or programmatic:true it is free. Fields of `options`: prompt (required), platform (tiktok|youtube|youtube-shorts|instagram-reels|instagram-feed|facebook-feed|square), styleHint (social|explainer|motion3d|cinematic|documentary|flat2d), durationHintSec, sceneCount, sceneSec, quality (draft|standard|delivery), craft (directed|classic), programmatic (free engine, no AI), brandKitId, references [{path, role, note}], shapeLocked.',
    {
      options: z
        .object({
          prompt: z.string(),
          platform: platform.optional(),
          styleHint: style.optional(),
          durationHintSec: z.number().optional(),
          sceneCount: z.number().optional(),
          sceneSec: z.number().optional(),
          quality: z.enum(['draft', 'standard', 'delivery']).optional(),
          craft: z.enum(['directed', 'classic']).optional(),
          programmatic: z.boolean().optional(),
          brandKitId: z.string().optional(),
          shapeLocked: z.boolean().optional()
        })
        .passthrough()
    }
  ),
  spec('prompt:enhance', 'prompt_enhance', 'Turn a rough idea into a full production brief (uses the AI; small cost).', {
    request: z.object({ idea: z.string(), platform: platform.optional(), styleHint: style.optional(), durationSec: z.number().optional() }).passthrough()
  }),
  spec('templates:list', 'templates_list', 'Saved prompt templates.'),
  spec('templates:save', 'templates_save', 'Save a prompt template: {name, emoji?, sections:[…], platform?, style?, durationSec?}.', { template: any('template object') }),
  spec('templates:remove', 'templates_remove', 'Delete a saved prompt template.', { id: id('template') }),
  spec('gen:cancel', 'video_cancel', 'Stop a running video job. Without projectId it stops all of them.', { projectId: opt(z.string()) }),
  spec('gen:busy', 'video_busy', 'Whether any video job is running.'),
  spec('gen:jobs', 'video_jobs', 'The video jobs running now: id, projectId, title, kind, startedAt.'),
  spec('gen:rerender', 'video_rerender', 'Render an existing project again from its saved spec. Runs in the background — follow with wait_for_job.', { projectId: id('project') }),
  spec('gen:revise', 'video_revise_scene', 'Change one scene of a video using plain-words feedback ("make it calmer"). Runs in the background.', { projectId: id('project'), sceneId: str('scene id from the project spec'), feedback: str('what to change') }),
  spec('gen:applyEdit', 'video_apply_edit', "Replace a project's video spec with an edited one and render it (the manual editor). `spec` must be a full valid VideoSpec taken from project_get and changed.", { projectId: id('project'), spec: any('edited VideoSpec') }),
  spec('gen:resume', 'video_resume', 'Resume a project whose generation was interrupted.', { projectId: id('project') }),

  // ---------------------------------------------------------------- projects (videos made with Create)
  spec('projects:list', 'projects_list', 'All videos made with Create: id, title, platform, state, workspace, times.'),
  spec('project:get', 'project_get', 'One video: meta, spec (scenes), generated HTML, folder and renders. Large images are replaced by a placeholder.', { id: id('project') }),
  spec('project:history', 'project_history', "The saved versions of a video's spec.", { id: id('project') }),
  spec('project:historyGet', 'project_history_get', "One saved version of a video's spec.", { id: id('project'), at: z.number().describe('timestamp from project_history') }),
  spec('project:usage', 'project_usage', 'What a video cost: AI calls, dollars spent and saved.', { id: id('project') }),
  spec('project:state', 'project_state', 'The saved progress/state of a video (stages done, activity log).', { id: id('project') }),
  spec('project:move', 'project_move', 'Move a video into another Project (workspace).', { id: id('project'), workspaceId: id('Project (workspace)') }),
  confirm('project:delete', 'project_delete', 'PERMANENTLY delete a video and its files. removeCopy (default true) also sends the copy in the Project folder to the Recycle Bin.', { id: id('project'), removeCopy: opt(z.boolean()) }, (a) => `An AI agent wants to permanently delete the video "${String(a.id)}". This cannot be undone.`),
  spec('usage:erased', 'usage_erased', 'Total spend of videos that were deleted (kept for the books).'),
  spec('project:reveal', 'project_reveal', "Show a video's folder (or one of its files) in the file explorer on the person's computer.", { id: id('project'), filePath: opt(z.string()) }),
  spec('project:play', 'project_play', "Open a rendered video in the person's video player.", { id: id('project'), filePath: opt(z.string().describe('rendered file, absolute or project-relative')) }),

  // ---------------------------------------------------------------- Projects (workspaces) and the output folder
  spec('workspace:state', 'workspaces_state', 'All Projects (workspaces) and which one is active.'),
  spec('workspace:get', 'workspace_get', 'One Project (workspace).', { id: id('Project (workspace)') }),
  spec('workspace:setActive', 'workspace_set_active', 'Make a Project the active one (new work goes into it).', { id: id('Project (workspace)') }),
  spec('workspace:create', 'workspace_create', 'Create a new Project.', { name: str() }),
  spec('workspace:rename', 'workspace_rename', 'Rename a Project.', { id: id('Project (workspace)'), name: str() }),
  spec('workspace:update', 'workspace_update', "Change a Project's details: patch {name?, notes?, outputDir?, …}.", { id: id('Project (workspace)'), patch: any('fields to change') }),
  spec('workspace:archive', 'workspace_archive', 'Archive a Project (reversible).', { id: id('Project (workspace)') }),
  spec('workspace:restore', 'workspace_restore', 'Restore an archived Project.', { id: id('Project (workspace)') }),
  spec('workspace:pickFolder', 'workspace_pick_folder', 'Choose the output folder for a Project: pass the folder in `paths` (one folder); returns it. Then set it with workspace_update.', { current: opt(z.string()) }, { pick: { kind: 'open', what: 'folder', max: 1 } }),
  spec('workspace:revealFolder', 'workspace_reveal_folder', "Open a Project's output folder in the file explorer.", { id: id('Project (workspace)') }),
  spec('output:list', 'output_list', "The videos saved in a Project's output folder.", { workspaceId: id('Project (workspace)') }),
  spec('output:open', 'output_open', "Open a Project's output folder (or its subfolder for a tool: create|record|market|footage) in the file explorer.", { workspaceId: id('Project (workspace)'), tool: opt(z.string()) }),
  spec('output:show', 'output_show', 'Show one saved copy in the file explorer.', { file: str('path of a saved copy') }),
  spec('output:recreate', 'output_recreate', "Recreate a Project's output folder if it went missing.", { workspaceId: id('Project (workspace)') }),
  spec('output:locate', 'output_locate', 'Point a saved video to its moved file: ref is the record reference from output_list.', { workspaceId: id('Project (workspace)'), ref: any('record reference') }),
  spec('output:copiesFor', 'output_copies_for', 'How many copies in the Project folder belong to a video (tool: create|record|market|footage).', { tool: str(), id: str('video / run id') }),
  human('output:confirmDelete', 'output_confirm_delete', "This is the person's own \"are you sure\" dialog; agents use the Allow/Deny step of the delete tools instead."),

  // ---------------------------------------------------------------- brand kits, references, assets, stock
  spec('brand:list', 'brand_list', 'Brand kits (name, colours, fonts, logos) and the last one used.'),
  spec('brand:create', 'brand_create', 'Create a brand kit.', { name: str() }),
  spec('brand:update', 'brand_update', 'Change a brand kit: patch {name?, colors?, fonts?, voice?, …}.', { id: id('brand kit'), patch: any('fields to change') }),
  confirm('brand:remove', 'brand_remove', 'Delete a brand kit.', { id: id('brand kit') }, (a) => `An AI agent wants to delete the brand kit "${String(a.id)}".`),
  spec('brand:setLastUsed', 'brand_set_last_used', 'Remember a brand kit as the last used one.', { id: id('brand kit') }),
  spec('brand:setLogo', 'brand_set_logo', "Set a brand kit's logo from an image file on this computer (png, svg, jpg, webp, gif). slot: onDark|onLight for a variant.", { id: id('brand kit'), path: str('image file path'), slot: opt(z.enum(['onDark', 'onLight'])) }),
  spec('brand:removeLogo', 'brand_remove_logo', "Remove a brand kit's logo.", { id: id('brand kit') }),
  spec('refs:inspect', 'refs_inspect', 'Look at reference pictures (paths on this computer): returns a thumbnail and suggested role for each.', { paths: paths('picture file paths') }),
  spec('refs:readVideo', 'refs_read_video', 'Learn the style of a reference video. request: {kind:"youtube", url} (read by AI, needs Gemini) or {kind:"file", path}.', { request: any('{kind:"youtube",url} or {kind:"file",path}') }),
  spec('assets:list', 'assets_list', 'The asset library. query: {kind?: image|video|voice|music|sfx, source?, query?}.', { query: opt(any('filters')) }),
  spec('assets:stats', 'assets_stats', 'Library totals by kind.'),
  spec('assets:update', 'assets_update', 'Edit an asset: patch {title?, tags?, sharing?, favorite?}.', { id: id('asset'), patch: any('fields to change') }),
  confirm('assets:remove', 'assets_remove', 'Delete an asset from the library.', { id: id('asset') }, (a) => `An AI agent wants to delete the library asset "${String(a.id)}".`),
  spec('assets:reveal', 'assets_reveal', 'Show an asset file in the file explorer.', { id: id('asset') }),
  spec('assets:upload', 'assets_upload', "Add the person's own files (images, clips, music) to the library from paths on this computer.", { paths: paths('file paths'), tags: opt(z.array(z.string())) }),
  spec('stock:search', 'stock_search', 'Search free stock media. kind: image|video|music…', { kind: str(), query: str(), orientation: opt(z.enum(['portrait', 'landscape', 'square'])) }),
  spec('stock:download', 'stock_download', 'Download one stock result (from stock_search) into the library.', { result: any('one result object from stock_search'), tags: opt(z.array(z.string())) }),
  spec('assets:generate', 'assets_generate', 'Generate an asset with AI (costs money unless the mock provider is used): {kind: image|video|voice|music, prompt, orientation?, shots?}.', {
    request: z.object({ kind: z.enum(['image', 'video', 'voice', 'music']), prompt: z.string() }).passthrough()
  }),
  {
    ...confirm('assets:exportPack', 'assets_export_pack', 'Write the shareable assets to a share-pack folder. Pass the destination folder in `paths`.', noArgs, () => 'An AI agent wants to export your shareable assets to a folder.'),
    pick: { kind: 'open', what: 'folder', max: 1 }
  },
  spec('assets:importPack', 'assets_import_pack', 'Import a share-pack folder into the library. Pass the pack folder in `paths`.', noArgs, { pick: { kind: 'open', what: 'folder', max: 1 } }),

  // ---------------------------------------------------------------- footage editing
  spec('footage:status', 'footage_status', 'The footage job running now, if any.'),
  spec('footage:capabilities', 'footage_capabilities', 'What the footage editor can do on this computer and plan.'),
  spec('footage:list', 'footage_list', 'All footage projects.'),
  spec('footage:get', 'footage_get', 'One footage project: clips, understanding, edits.', { id: id('footage project') }),
  spec('footage:posters', 'footage_posters', "Poster images of a footage project's clips.", { id: id('footage project') }),
  spec('footage:pickFolders', 'footage_pick_folders', 'Choose footage folders: pass them in `paths`; returns the ones that exist. Then use footage_create / footage_add_folders.', noArgs, { pick: { kind: 'open', what: 'folders' } }),
  spec('footage:pickMusic', 'footage_pick_music', 'Choose a music file: pass it in `paths` (one file).', noArgs, { pick: { kind: 'open', what: 'file', max: 1 } }),
  spec('footage:pickReferences', 'footage_pick_references', 'Choose reference files (md, txt, jpg, png): pass them in `paths`.', noArgs, { pick: { kind: 'open', what: 'files' } }),
  spec('footage:create', 'footage_create', 'Create a footage project from folders of videos on this computer.', { name: str(), folders: paths('folder paths') }),
  spec('footage:addFolders', 'footage_add_folders', 'Add folders to a footage project.', { id: id('footage project'), folders: paths('folder paths') }),
  spec('footage:removeFolder', 'footage_remove_folder', 'Remove a folder from a footage project (files stay on disk).', { id: id('footage project'), folder: str() }),
  spec('footage:rename', 'footage_rename', 'Rename a footage project.', { id: id('footage project'), name: str() }),
  spec('footage:scan', 'footage_scan', "Scan the project's folders for clips (background; follow with wait_for_job on the project id).", { id: id('footage project') }),
  spec('footage:understand', 'footage_understand', 'Let the AI watch and describe the clips (background; may cost money).', { id: id('footage project') }),
  spec('footage:estimate', 'footage_estimate', 'Estimate the cost of understanding the clips.', { id: id('footage project') }),
  spec('footage:plan', 'footage_plan', 'Make an edit plan from a brief: request {prompt, shape (9:16|16:9|4:5|1:1), durationSec?, music ("auto-mood" or a choice), loudness?, captions?}.', { id: id('footage project'), request: any('plan request') }),
  spec('footage:tighten', 'footage_tighten', 'Tighten an edit plan (remove dead air).', { id: id('footage project'), plan: any('edit plan') }),
  spec('footage:render', 'footage_render', 'Render an edit plan into a video (background; follow with wait_for_job on the project id).', { id: id('footage project'), plan: any('edit plan'), prompt: str('the brief it came from') }),
  spec('footage:cancel', 'footage_cancel', 'Stop the running footage job.'),
  spec('footage:decide', 'footage_decide', 'Answer the questions the editing agent asked (answers: array, or null to cancel).', { answers: any('decision answers or null') }),
  spec('footage:instruct', 'footage_instruct', 'Send a plain-words instruction to the running editing agent.', { text: str() }),
  spec('footage:run', 'footage_run', 'Run the full editing agent (understand → plan → decide → render → review). Request: {prompt, shape, durationSec?, …}. Background; follow with wait_for_job on the project id.', { id: id('footage project'), request: any('run request') }),
  spec('footage:pariReport', 'footage_pari_report', "The editing agent's last report for a project.", { id: id('footage project') }),
  spec('footage:setAgentMode', 'footage_set_agent_mode', 'Set how much the editing agent asks vs decides: mode "ask" or "auto".', { id: id('footage project'), mode: str() }),
  spec('footage:setBrief', 'footage_set_brief', 'Save the standing brief of a project (tone, audience, references…).', { id: id('footage project'), brief: any('brief object') }),
  confirm('footage:removeEdit', 'footage_remove_edit', 'Delete one rendered edit of a footage project.', { id: id('footage project'), editId: str(), removeCopy: opt(z.boolean()) }, (a) => `An AI agent wants to delete an edit of footage project "${String(a.id)}".`),
  confirm('footage:delete', 'footage_delete', 'Delete a footage project (the original clips stay on disk).', { id: id('footage project') }, (a) => `An AI agent wants to delete the footage project "${String(a.id)}".`),
  spec('footage:move', 'footage_move', 'Move a footage project into another Project (workspace).', { id: id('footage project'), workspaceId: id('Project (workspace)') }),
  spec('footage:play', 'footage_play', "Open a rendered file in the person's video player.", { file: str('path') }),
  spec('footage:reveal', 'footage_reveal', 'Show a file in the file explorer.', { file: str('path') }),

  // ---------------------------------------------------------------- Record an app
  spec('apprec:state', 'apprec_state', 'Saved apps and runs of "Record an app" (small summary by default; app_id, run_id, limit, summary:false for more).', { app_id: z.string().optional(), run_id: z.string().optional(), limit: z.number().optional(), summary: z.boolean().optional() }),
  spec('apprec:save', 'apprec_save', 'Create or update a saved app (merged into the saved one; replace:true overwrites). Typed fields: id, name, url, urls, context, steps, narration, voiceDirection, styleNotes, browser, signIn, username, guardrailText, checks{stayOnSites,readOnly,noDelete,noSpend,noSettings,privacyMode,allowPost}, onUnmatched, strict, depth, mode, launch, targetSec, platform, useAi, aiMedia, aiMusic, agentMode, reviewFirst, brandId, brandSource, styleImages, styleLinks. Turning a check off needs the person to Allow.', { app: any('app object') }),
  confirm('apprec:remove', 'apprec_remove', 'Delete a saved app (its runs stay unless removed).', { id: id('saved app') }, (a) => `An AI agent wants to delete the saved app "${String(a.id)}".`),
  confirm('apprec:removeMany', 'apprec_remove_many', 'Delete several saved apps.', { ids: z.array(z.string()) }, (a) => `An AI agent wants to delete ${(a.ids as unknown[])?.length ?? 0} saved apps.`),
  spec('apprec:duplicate', 'apprec_duplicate', 'Duplicate saved apps. opts {copyRoute?: boolean}.', { ids: z.array(z.string()), opts: opt(any('options')) }),
  spec('apprec:move', 'apprec_move', 'Move saved apps into a Project (workspace).', { ids: z.array(z.string()), workspaceId: id('Project (workspace)') }),
  spec('apprec:mapOpen', 'apprec_map_open', 'Load a product-map JSON file made by another AI. Pass the file in `paths`.', noArgs, { pick: { kind: 'open', what: 'file', max: 1 } }),
  spec('apprec:mapLive', 'apprec_map_live', 'Compare an opened product map with the live app by opening its pages in the recorder\'s browser (optional, slow, read-only): token from apprec_map_open; opts {login?, signInFrom?}. Blocks until finished; import_product_map handles the waiting for you.', { token: str(), opts: opt(any('options')) }),
  spec('apprec:mapLiveCancel', 'apprec_map_live_cancel', 'Stop reading a live product map.'),
  spec('apprec:mapImport', 'apprec_map_import', 'Make draft flows (one per job) from a product map opened with apprec_map_open (token). The live check is optional: import works right after open. opts {jobIds?, signInFrom?}. Returns counts; import_product_map also returns the flow ids.', { token: str(), opts: opt(any('options')) }),
  spec('apprec:skillInfo', 'apprec_skill_info', 'Information on the product-map skill for coding agents.'),
  spec('apprec:skillInstall', 'apprec_skill_install', "Install the product-map skill into the person's Claude Code folder.", { replace: opt(z.boolean()) }),
  spec('apprec:skillZip', 'apprec_skill_zip', 'Save the product-map skill as a zip. Pass the destination .zip path in `paths`.', noArgs, { pick: { kind: 'save', what: 'zip file', max: 1 } }),
  spec('apprec:skillPrompt', 'apprec_skill_prompt', 'Text to give another AI so it can map a product: opts {projectName?, url?}.', { opts: opt(any('options')) }),
  spec('apprec:attach', 'apprec_attach_document', 'Attach a plain-text notes file (txt, md, csv, json; 200 KB max) to a recording brief. Pass the file in `paths`; returns {document:{name,text}}.', noArgs, { pick: { kind: 'open', what: 'file', max: 1 } }),
  spec('apprec:pickStyle', 'apprec_pick_style', 'Choose reference pictures (up to 3) or one video as the style of a recording: kind images|video; pass files in `paths`.', { kind: z.enum(['images', 'video']) }, { pick: { kind: 'open', what: 'files', max: 3 } }),
  spec('apprec:signInOnce', 'apprec_sign_in_once', 'Open the plain browser window where the PERSON signs in to the app once. You cannot type their password; the person does it.', { id: id('saved app') }),
  spec('apprec:takeover', 'apprec_takeover', 'Take over the browser during a recording (hand control to the person).'),
  spec('apprec:start', 'apprec_start', 'Start recording an app. opts {reuse?, watch?}. Background; returns {job_id, run_id}: follow with wait_for_job.', { id: id('saved app'), opts: opt(any('options')) }),
  spec('apprec:rehearsalPoint', 'apprec_rehearsal_point', 'Answer a paused step by pointing: fx, fy are 0–1 fractions of the page.', { pauseId: str(), fx: z.number(), fy: z.number() }),
  spec('apprec:rehearsalAnswer', 'apprec_rehearsal_answer', 'Answer a paused step with text.', { pauseId: str(), answer: str() }),
  spec('apprec:rehearsalSay', 'apprec_rehearsal_say', 'Tell the rehearsal what to do about a paused step, in words.', { pauseId: str(), text: str() }),
  spec('apprec:rehearsalTouch', 'apprec_rehearsal_touch', 'Keep a paused step waiting a little longer.', { pauseId: str() }),
  spec('apprec:rehearsalEdit', 'apprec_rehearsal_edit', 'Edit a rehearsal step.', { stepId: str() }),
  spec('apprec:reopen', 'apprec_reopen', 'Reopen a finished run at one step to redo from there.', { runId: id('run'), stepId: str() }),
  spec('apprec:revise', 'apprec_revise', 'Change a finished recording with plain-words feedback (background).', { runId: id('run'), request: str() }),
  spec('apprec:cancel', 'apprec_cancel', 'Stop the running recording. Say why in `reason`: it is kept on the run record.', { reason: opt(str('why the recording is being stopped')) }),
  spec('apprec:handoffDone', 'apprec_handoff_done', 'Tell the recording that the person finished what they did by hand.'),
  spec('apprec:decide', 'apprec_decide', 'Answer the questions the recording agent asked (answers array, or null to cancel).', { answers: any('decision answers or null') }),
  spec('apprec:review', 'apprec_review', 'Send edits to the review of a recording: edits {…}.', { edits: any('review edits') }),
  spec('apprec:play', 'apprec_play', "Open a finished recording in the person's video player.", { runId: id('run') }),
  spec('apprec:reveal', 'apprec_reveal', 'Show a recording in the file explorer.', { runId: id('run') }),
  spec('apprec:poster', 'apprec_poster', "A recording's poster image (data URL or null).", { runId: id('run') }),
  spec('apprec:describe', 'apprec_describe', 'Write the title/description/hashtags for a recording for one platform (AI, small cost).', { runId: id('run'), platformId: str(), custom: opt(z.string()), extra: opt(z.string()) }),
  spec('apprec:runUsage', 'apprec_run_usage', 'What a recording cost.', { runId: id('run') }),
  confirm('apprec:removeRun', 'apprec_remove_run', 'Delete a finished recording.', { runId: id('run'), removeCopy: opt(z.boolean()) }, (a) => `An AI agent wants to delete the recording "${String(a.runId)}".`),
  spec('apprec:revealRun', 'apprec_reveal_run', "Show a run's folder in the file explorer.", { runId: id('run') }),

  // ---------------------------------------------------------------- Market my business
  spec('market:state', 'market_state', 'Everything in "Market my business": businesses, ideas, runs, current job.'),
  spec('market:siteMd', 'market_site_md', 'The text the app learned from a business website.', { id: id('business') }),
  spec('market:save', 'market_save', 'Add a business by its website address (it is read in the background).', { domain: str('website address') }),
  spec('market:reanalyze', 'market_reanalyze', 'Read the business website again.', { id: id('business') }),
  spec('market:updateCard', 'market_update_card', 'Edit a video idea card: patch {title?, brief?, …}.', { businessId: id('business'), cardId: id('idea card'), patch: any('fields to change') }),
  spec('market:addCard', 'market_add_card', 'Add an empty video idea card.', { businessId: id('business') }),
  spec('market:removeCard', 'market_remove_card', 'Remove a video idea card.', { businessId: id('business'), cardId: id('idea card') }),
  spec('market:moreIdeas', 'market_more_ideas', 'Ask the AI for more video ideas (small cost).', { businessId: id('business') }),
  spec('market:start', 'market_start', 'Make the video for one idea card (background; follow with wait_for_job).', { businessId: id('business'), cardId: id('idea card') }),
  spec('market:revise', 'market_revise', 'Change a finished marketing video with plain-words feedback.', { runId: id('run'), request: str() }),
  spec('market:cancel', 'market_cancel', 'Stop the running marketing job.'),
  spec('market:setMode', 'market_set_mode', 'Set how much the marketing agent asks vs decides: mode "ask" or "auto".', { businessId: id('business'), mode: str() }),
  spec('market:decide', 'market_decide', 'Answer the questions the marketing agent asked (answers array, or null to cancel).', { answers: any('decision answers or null') }),
  spec('market:play', 'market_play', 'Open a finished marketing video in the player.', { runId: id('run') }),
  spec('market:reveal', 'market_reveal', 'Show a marketing video in the file explorer.', { runId: id('run') }),
  spec('market:poster', 'market_poster', "A marketing video's poster image (data URL or null).", { runId: id('run') }),
  spec('market:runUsage', 'market_run_usage', 'What a marketing video cost.', { runId: id('run') }),
  confirm('market:removeRun', 'market_remove_run', 'Delete a finished marketing video.', { runId: id('run'), removeCopy: opt(z.boolean()) }, (a) => `An AI agent wants to delete the marketing video "${String(a.runId)}".`),
  spec('market:move', 'market_move', 'Move a business into another Project (workspace).', { id: id('business'), workspaceId: id('Project (workspace)') }),
  confirm('market:remove', 'market_remove', 'Delete a business and its ideas.', { id: id('business') }, (a) => `An AI agent wants to delete the business "${String(a.id)}".`),

  // ---------------------------------------------------------------- feedback
  spec('feedback:save', 'feedback_save', "Save the person's rating of a video: mode (create|record|market|footage), videoId, rating, reasons [..], comment.", { mode: str(), videoId: str(), rating: z.union([z.number(), z.string()]).describe('rating (a number, or up/down)'), reasons: opt(z.array(z.string())).describe('reasons'), comment: opt(z.string()).describe('free text') }),
  spec('feedback:get', 'feedback_get', 'The saved rating of a video.', { videoId: str() })
]

export const CHANNEL_NAMES = new Set(CHANNELS.map((c) => c.channel))

/** structural checks on the catalog (used by the tests) */
export function validateCatalog(): string[] {
  const problems: string[] = []
  const names = new Set<string>()
  const channels = new Set<string>()
  for (const c of CHANNELS) {
    if (!/^[a-z][a-z0-9_]*$/.test(c.name)) problems.push(`bad tool name ${c.name}`)
    if (names.has(c.name)) problems.push(`duplicate tool name ${c.name}`)
    if (channels.has(c.channel)) problems.push(`duplicate channel ${c.channel}`)
    names.add(c.name)
    channels.add(c.channel)
    if (c.safety === 'human_only' && !c.reason) problems.push(`${c.channel} is human_only without a reason`)
    if (c.safety === 'confirm' && !c.ask) problems.push(`${c.channel} is confirm without a question`)
  }
  return problems
}
