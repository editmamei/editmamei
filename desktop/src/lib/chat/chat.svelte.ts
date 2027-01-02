// The chat's state: the conversation, the provider status and the turn runner. A finished conversation is saved on this computer (history.ts).
import { errorText } from '../errors';
import { engine } from '../engine.svelte';
import { missingEditorText } from '../guidance';
import { updates } from '../updates.svelte';
import { account, tauriAccountIO } from '../account.svelte';
import { signInEra } from '../connect';
import { accountModels } from '../account-models.svelte';
import { connectLinkState as link } from '../connect-state.svelte';
import { edition } from '../edition.svelte';
import { toolsOnPlan } from '../gating';
import { accountProvider, MODEL_GONE_TEXT, type AccountIO } from './account-ai';
import type { AccountModel } from './account-models';
import { sanitizeBlocks } from '../panel-host';
import { anthropicProvider } from './anthropic';
import { anthropicKeyIsSet, tauriAnthropicIO } from './anthropic-tauri';
import {
  balanceLabel,
  isEditmameiAiBase,
  EDITMAMEI_AI_MAX_IMAGES,
  isLocalBase,
  openaiProvider,
  promptCacheFor,
  type ModelInfo,
  type ProviderModel,
  type SavedProvider
} from './openai';
import { providerBalance, providerKeyIsSet, providersList, tauriOpenAIIO } from './openai-tauri';
import {
  choiceValue,
  configuredModels,
  effectiveInfo,
  isConfigured,
  modelChoices,
  parseChoice,
  pickModel,
  resolveSavedModel,
  type ModelChoice,
  type ModelEntry
} from './models';
import { COMPACT_NOTICE, ContextBudget } from './compact';
import { METERED_MAX_FAILURES, METERED_MAX_STEPS, runTurn, type ToolRun, type TurnEnd } from './loop';
import { CHECK_SPEC, CHECK_TOOL, checkEdit, checklistPrompt, engineList, keepList, LIST_TOOL, listSpec, withList } from './checklist';
import { GENERAL_PLAN_PROMPT, GENERAL_PLAN_SPEC, GENERAL_PLAN_TOOL, HIDDEN_FOR_APP_PLANNING, LastPlan, MINDSET_PROMPT, MINDSET_TOOL, MINDSET_TOOL_SPEC, MINDSET_TOOL_SPEC_VERBS, PLAN_VERB, callPlanner, generalPlan, planWithMindset, plannerOf } from './preplan';
import { CLOUD_PHOTOS_PROMPT, CLOUD_SPECS, cloudPhotos, isCloudTool } from './cloud-photos';
import { chatExportDir, chatWorkDir, exportDirLine, PHOTOCRAFT_SAVES_LINE, userHome, workDirLine, workFolderLine } from './workdir';
import { composeMessage, type Attachment } from './attachments';
import { cacheNote, contextUsed, contextWindow, meterDetail, meterShare, meterText } from './context';
import { ollamaList, ollamaProvider, ollamaShow, setAllowRemote, tauriOllamaIO, type OllamaModelInfo } from './ollama';
import { noteModeChange, systemPrompt } from './prompt';
import { outcomeFromResult } from './results';
import { baseName } from './describe';
import { aiSettings, saveAiSettings } from './settings.svelte';
import { gatePanelCall, type ToolCard } from './panel-call';
import { invoke } from '@tauri-apps/api/core';
import { ApprovalPolicy, type Answer } from './approvals';
import { nextQueued, type QueuedMessage } from './queue';
import {
  ADD_PHOTO_TOOL,
  chatTools,
  FIND_PHOTOS_TOOL,
  folderToGrant,
  GET_PHOTO_TOOL,
  homeAliases,
  isChatDenied,
  isEditing,
  planRefuses,
  isPlanReply,
  prefersGimp,
  toolSpecsForView,
  toolView,
  type ApprovalNeed,
  type WorkMode
} from './tools';
import { buildCatalog, catalogText, verbFamilies, type ToolCatalog } from './families';
import { editorInChat, editorOfCall } from './editor-of';
import { SMALL_TOOLS_NOTE, smallToolsFor } from './small-tools';
import { HistoryKeeper, restoreChat } from './history';
import { chatLoad, chatSave, historyPrefs } from './history.svelte';
import type { ChatMsg, Provider, ToolCall, Usage } from './types';
import { bump, chatTarget, countRun, lastReplyError, reportRun, type ModelRef } from '../telemetry';

/** The app's own tools that only look or plan: they change no photo, so they run without asking and in Plan mode. */
const APP_LOOKS: ReadonlySet<string> = new Set([MINDSET_TOOL, GENERAL_PLAN_TOOL, LIST_TOOL, CHECK_TOOL, FIND_PHOTOS_TOOL]);

const MODELS_FAILED_TEXT =
  'The models of Editmamei AI could not be loaded. The app tries again in a moment. If this stays, check your internet connection.';

class ChatStore {
  messages = $state<ChatMsg[]>([]);
  busy = $state(false);
  /** Messages the person typed while a turn ran, oldest first: each is sent when a turn ends. */
  pending = $state<QueuedMessage[]>([]);
  private nextQueuedId = 1;
  /** The queued message to send once the turn that "Send now" stopped has ended. */
  private steerTo: number | null = null;
  /** Plan: the assistant only looks and proposes (read-only tools). Edit: every offered tool. */
  workMode = $state<WorkMode>('edit');
  ollamaModels = $state.raw<OllamaModelInfo[]>([]);
  ollamaError = $state('');
  ollamaLoaded = $state(false);
  /** The saved keys and providers have been read at least once. */
  private keysRead = $state(false);
  keySet = $state(false);
  /** The saved OpenAI-compatible providers, and which of them have a key. */
  providers = $state.raw<SavedProvider[]>([]);
  providerKeys = $state.raw<Record<string, boolean>>({});
  /** The Editmamei AI balance in dollars by provider id; a provider whose balance could not be read has no entry. */
  balances = $state.raw<Record<string, number>>({});
  vision = $state(false);
  thinking = $state(false);
  supportsTools = $state(true);
  /**
   * What a panel last told the model through updateModelContext. It is context for the NEXT user turn: shown as
   * a chip and added to the conversation when the user sends, never a turn by itself. A newer update replaces it.
   */
  panelContext = $state<{ text: string; images: { data: string; mimeType: string }[] } | null>(null);
  /** ui/message that arrived while a turn was running; it joins the conversation when the turn ends (no turn of its own). */
  private queued: ChatMsg[] = [];
  /** Approval cards for calls a panel made (the model's own calls show their card in the conversation). */
  panelCards = $state<ToolCard[]>([]);
  private abort: AbortController | null = null;
  /** The open approval question of each panel; Stop answers them all no. */
  private panelPending = new Map<string, AbortController>();
  /** Prompt size and shortening state of this chat (local models only). */
  private budget: ContextBudget | null = null;
  /** Panels shown by the run in progress (for the usage counts). */
  private runPanels = 0;
  /** The app-side plan this conversation is working to (preplan.ts). */
  private lastPlan = new LastPlan();
  /** One quiet line when the last save failed; '' otherwise. */
  historyError = $state('');
  /** Counts saves, so the list of saved chats knows to read again. */
  savedTick = $state(0);
  /** Tokens the conversation filled at the last request, as the provider reported them; null before any. */
  contextTokens = $state<number | null>(null);
  /** The model that count came from: a count from another model is not shown against this one's size. */
  private contextFrom = $state('');
  /** Names this conversation to a model's cache: random, kept nowhere, and new with each chat. */
  private cacheKey = crypto.randomUUID();
  /** The last request's prompt and the part of it the provider read from its cache, for the meter's tooltip. */
  private lastCache = $state<Pick<Usage, 'input' | 'cached'> | null>(null);
  /** Editmamei AI is busy and the turn waits its turn: how many people share the model (0: not known); null when it does not wait. */
  sharing = $state<number | null>(null);
  /** The running turn is on the person's account. */
  private onAccount = false;
  /** Saves the conversation on this computer after each finished turn. */
  private history = new HistoryKeeper({
    save: chatSave,
    messages: () => this.messages,
    busy: () => this.busy,
    enabled: () => historyPrefs.keep,
    onSaved: () => {
      this.historyError = '';
      this.savedTick++;
    },
    onError: (m) => (this.historyError = m)
  });
  /** Which calls ask the user, and what "Allow for this chat" covers. */
  private policy = new ApprovalPolicy(
    (name) => engine.tools.find((t) => t.name === name),
    () => aiSettings.approvals,
    (path) => invoke<string>('real_path', { path }).catch(() => null),
    async () => ({
      work: aiSettings.workFolder || null,
      temp: await chatWorkDir(),
      home: await userHome(),
      saves: await chatExportDir(aiSettings.exportDir)
    }),
    (path) => invoke<boolean>('path_entry', { path }).catch(() => true),
    (call) => editorOfCall(call.args, this.messages, engine.loadedEditors.filter((e) => !engine.absentEditors.includes(e)))
  );

  /** The person's home folder once known (for the approval card; the policy asks for it itself). */
  home = $state<string | null>(null);

  /** The folder "Allow this folder for this chat" would allow for a call, or null. */
  folderToGrant(name: string, args: Record<string, unknown>): string | null {
    return folderToGrant(name, args, homeAliases(this.home));
  }

  /** A visible warning that does not stop the chat, or ''. */
  get warning(): string {
    if (aiSettings.provider === 'ollama' && !this.ollamaError && aiSettings.ollamaModel && !this.supportsTools) {
      return `${aiSettings.ollamaModel} does not support tools, so it can talk but cannot work on your photos. Choose a model that lists tools.`;
    }
    if (aiSettings.provider === 'openai-compatible' && this.savedModel && this.savedInfo.tools === false) {
      return `${this.savedModel.id} is marked as not calling tools, so it can talk but cannot work on your photos. Choose another model, or change that in Settings → AI providers.`;
    }
    return '';
  }

  /** A tool call is waiting for the user's Allow or Deny. */
  get waitingForApproval(): boolean {
    return this.panelCards.length > 0 || this.messages.some((m) => m.role === 'tool' && m.approval?.state === 'asking');
  }

  /** The turn is running and nothing on screen is moving: the model has not answered yet (or the engine is still starting). */
  get awaitingModel(): boolean {
    if (!this.busy) return false;
    const last = this.messages[this.messages.length - 1];
    return !last || last.role === 'user' || (last.role === 'assistant' && !last.text && !last.error && !last.toolCalls.length);
  }

  /** The context meter's line and fill (0 to 1, or null when the model's size is not known); null before any count. */
  get contextMeter(): { text: string; detail: string; share: number | null } | null {
    if (this.contextTokens === null || this.contextFrom !== this.modelKey) return null;
    const known = this.usingAccount
      ? this.accountModel?.context
      : this.savedInfo.context_window;
    const window = contextWindow(aiSettings.provider, aiSettings.numCtx, known);
    return {
      text: meterText(this.contextTokens, window),
      detail: meterDetail(this.contextTokens, window) + (this.lastCache ? cacheNote(this.lastCache) : ''),
      share: meterShare(this.contextTokens, window)
    };
  }

  /** The provider and model the chat is set to, as one string. */
  private get modelKey(): string {
    return aiSettings.provider === 'ollama' ? `${this.choice}@${aiSettings.numCtx}` : this.choice;
  }

  /** Whether the chosen model can be shown photos the user attaches. */
  get canSeeImages(): boolean {
    if (this.usingAccount) return this.accountModel?.maxImages !== 0;
    if (aiSettings.provider === 'anthropic') return true;
    if (aiSettings.provider === 'openai-compatible') return this.savedInfo.images !== false;
    return this.vision;
  }

  /** The file name of the photo opened most recently in this chat, for plain-words cards. */
  get lastOpenedName(): string | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role === 'tool' && /^((ps|gimp)_open_document|open_photo)$/.test(m.name) && typeof m.args.file_path === 'string') {
        return baseName(m.args.file_path);
      }
    }
    return undefined;
  }

  /** Switches the chat to the user's Anthropic key. True when a key is saved, so the chat can send right away. */
  async useAnthropic(): Promise<boolean> {
    await this.choose('anthropic');
    return this.keySet;
  }

  /** The saved provider the chat is set to, when it is set to one. */
  get saved(): SavedProvider | undefined {
    return this.providers.find((p) => p.id === aiSettings.providerId);
  }

  /** The model of that provider the chat uses: the one chosen, else the provider's first switched-on model. */
  get savedModel(): ProviderModel | undefined {
    return resolveSavedModel(this.saved?.models, aiSettings.providerModel);
  }

  /** What is known about that model (the person's settings over the provider's list). */
  private get savedInfo(): ModelInfo {
    return aiSettings.provider === 'openai-compatible' ? effectiveInfo(this.savedModel) : {};
  }

  /** The saved provider's address with the model the chat uses, for the usage counts. */
  get savedTarget(): { base_url: string; model: string } | undefined {
    const p = this.saved;
    return p ? { base_url: p.base_url, model: this.savedModel?.id ?? '' } : undefined;
  }

  /** Whether the chat is set to Editmamei AI on the person's own account (their credits pay). */
  get usingAccount(): boolean {
    return aiSettings.provider === 'editmamei';
  }

  /** Whether the chat is set to Editmamei AI through a saved key. */
  get usingEditmameiKey(): boolean {
    return aiSettings.provider === 'openai-compatible' && !!this.saved && isEditmameiAiBase(this.saved.base_url);
  }

  /** The model of Editmamei AI the chat is set to, while the service offers it. */
  private get accountModel(): AccountModel | undefined {
    return this.usingAccount ? accountModels.find(aiSettings.editmameiModel) : undefined;
  }

  /** Whether a model answers that gets the short tool list, small tools and the app's planning: an open model of Editmamei AI. */
  get usingOpenModel(): boolean {
    return this.turnOpen ?? (this.usingEditmameiKey || this.accountModel?.tools === 'small');
  }

  /** Whether Editmamei AI answers at all, on the account or through a key: a turn then has a tighter step cap and pauses on a tool that keeps failing. */
  get metered(): boolean {
    return this.usingEditmameiKey || this.usingAccount;
  }

  /** The same for the turn that runs, as it started: the list can change meanwhile. Null when none runs. */
  private turnOpen: boolean | null = null;

  /** Signed in, with nothing to use but the models of Editmamei AI, and the app never had their list. */
  get listMissing(): boolean {
    return link.linked && !accountModels.menu && (this.usingAccount || !this.choices.length);
  }

  /** What the chat waits to hear before it can say whether it is ready. */
  get checking(): boolean {
    if (this.usingAccount) return this.signInUnknown || (this.listMissing && !accountModels.failed);
    if (!this.keysRead || (aiSettings.provider === 'ollama' && !this.ollamaLoaded)) return true;
    if (this.listMissing) return !accountModels.failed;
    // Without a model: until everything that could bring one has answered, so nobody's own setup looks lost.
    return !this.entries.length && (!this.ollamaLoaded || this.signInUnknown);
  }

  /** The sign-in has not been read yet: on a Mac the keychain may be asking the person first. */
  private get signInUnknown(): boolean {
    return link.status === null && !link.error;
  }

  /** Signing in is what the chat needs: it is set to the person's account, or has no model at all. */
  get needsSignIn(): boolean {
    if (link.linked || this.checking) return false;
    return this.usingAccount || !this.entries.length;
  }

  /** The balance line for the chat footer, or '' when it is not known or the chat uses another provider. */
  get balanceText(): string {
    const b = this.usingEditmameiKey && this.saved ? this.balances[this.saved.id] : undefined;
    return b === undefined ? '' : balanceLabel(b);
  }

  /** Reads the balance of every saved Editmamei AI provider that has a key. A failure leaves nothing to show, never an error. */
  async refreshBalances(): Promise<void> {
    const next: Record<string, number> = {};
    await Promise.all(
      this.providers
        .filter((p) => isEditmameiAiBase(p.base_url) && this.providerKeys[p.id])
        .map(async (p) => {
          try {
            const b = await providerBalance(p.id);
            if (Number.isFinite(b.balance_usd)) next[p.id] = b.balance_usd;
          } catch {
            // no balance line
          }
        })
    );
    this.balances = next;
  }

  /** Switches the chat to a saved provider (its chosen model, else its first). */
  async useSaved(id: string): Promise<void> {
    await this.choose(`saved:${id}`);
  }

  /** The value the model picker holds for the current choice: `editmamei:<model>`, `ollama:<model>`, `anthropic:<model>` or `saved:<id>:<model>`. */
  get choice(): string {
    const model = {
      editmamei: aiSettings.editmameiModel,
      anthropic: aiSettings.anthropicModel,
      ollama: aiSettings.ollamaModel,
      'openai-compatible': this.savedModel?.id ?? aiSettings.providerModel
    }[aiSettings.provider];
    return choiceValue(aiSettings.provider, aiSettings.providerId, model);
  }

  /** The models that are set up, in the order the cards and pickers list them. */
  get entries(): ModelEntry[] {
    return configuredModels({
      signedIn: link.linked,
      accountModels: accountModels.menu && accountModels.models,
      ollamaAdded: aiSettings.ollamaAdded,
      ollamaChosen: aiSettings.ollamaChosen,
      ollamaLoaded: this.ollamaLoaded,
      ollamaError: this.ollamaError,
      ollamaModelCount: this.ollamaModels.length,
      keySet: this.keySet,
      anthropicChosen: aiSettings.anthropicChosen,
      providers: this.providers,
      providerKeys: this.providerKeys
    });
  }

  /** Every model switched on, for the chat's picker. */
  get choices(): ModelChoice[] {
    return modelChoices(this.entries);
  }

  /** Whether the chat's current choice is a model that is switched on. */
  get choiceValid(): boolean {
    return isConfigured(this.choices, this.choice);
  }

  /** After adding a model: the chat uses it when it had no valid choice (an existing choice is never changed). */
  async chooseIfNone(value: string): Promise<void> {
    await this.refresh();
    // Without the list nobody knows that their model of Editmamei AI is not there.
    if (this.usingAccount && this.listMissing) return;
    if (!this.choiceValid) await this.choose(value);
  }

  /**
   * Applies a picker's value: a model (`saved:<id>:<model>`), or a provider alone, which keeps its chosen model when
   * that is still switched on and otherwise takes its first.
   */
  async choose(value: string): Promise<void> {
    const c = parseChoice(value);
    if (!c) return;
    if (c.kind === 'editmamei') {
      aiSettings.provider = 'editmamei';
      aiSettings.editmameiModel = c.model;
    } else if (c.kind === 'saved') {
      const models = this.providers.find((p) => p.id === c.id)?.models?.map((m) => m.id) ?? [];
      aiSettings.provider = 'openai-compatible';
      aiSettings.providerId = c.id!;
      aiSettings.providerModel = pickModel(c.model, aiSettings.providerModel, models);
    } else if (c.kind === 'anthropic') {
      aiSettings.provider = 'anthropic';
      aiSettings.anthropicModel = pickModel(c.model, aiSettings.anthropicModel, aiSettings.anthropicChosen);
    } else {
      aiSettings.provider = 'ollama';
      aiSettings.ollamaModel = pickModel(c.model, aiSettings.ollamaModel, aiSettings.ollamaChosen);
    }
    saveAiSettings();
    await this.refresh();
  }

  /** Why the chat cannot send yet, or '' when it can. */
  get blocker(): string {
    return (!updates.installing && this.editorBlocker) || this.aiBlocker;
  }

  /** No editor to work in: a message would use the model for an edit that cannot happen. */
  private get editorBlocker(): string {
    const missing = engine.missingEditor;
    return missing ? missingEditorText(missing, engine.awaitingRestart) : '';
  }

  /** The part of `blocker` that is about the AI, which the setup steps show apart from the editor. */
  get aiBlocker(): string {
    // The restart at the end of the install would cut a reply off.
    if (updates.installing) return 'An app update is installing. The app restarts when it is done.';
    if (this.usingAccount && !link.linked) {
      if (this.checking) return 'Checking your sign-in...';
      return 'Sign in to your Editmamei account to use Editmamei AI.';
    }
    if (this.listMissing) return this.checking ? 'Looking for your AI...' : MODELS_FAILED_TEXT;
    if (link.linked && !accountModels.models.length && (this.usingAccount || !this.choices.length)) {
      return 'Editmamei AI has no models right now. Try again later, or add an AI provider in Settings → AI providers.';
    }
    if (this.usingAccount && !this.choiceValid) {
      return aiSettings.editmameiModel ? 'The model you used is not available any more. Choose another one.' : 'Choose a model.';
    }
    if (!this.choiceValid) {
      if (this.checking) return 'Looking for your AI...';
      if (!this.entries.length) return 'Sign in to use Editmamei AI, or add an AI provider in Settings → AI providers.';
      return this.choices.length ? 'Choose a model.' : 'Switch on a model in Settings → AI providers.';
    }
    if (this.usingAccount) return '';
    if (aiSettings.provider === 'anthropic') return this.keySet ? '' : 'Add your Anthropic API key in Settings.';
    if (aiSettings.provider === 'openai-compatible') {
      const p = this.saved;
      if (!p) {
        return this.providers.length
          ? 'Choose a provider in Settings → AI providers.'
          : 'Add a provider in Settings → AI providers.';
      }
      if (!this.providerKeys[p.id] && !isLocalBase(p.base_url)) return `Add your ${p.name} key in Settings → AI providers.`;
      if (!this.savedModel) return `Switch on a ${p.name} model in Settings → AI providers.`;
      return '';
    }
    if (this.ollamaError) return this.ollamaError;
    if (!this.ollamaLoaded) return 'Looking for Ollama...';
    if (!this.ollamaModels.length) return 'Ollama has no models yet. Pull one, then refresh.';
    if (!aiSettings.ollamaModel) return 'Choose a model.';
    if (!this.ollamaModels.some((m) => m.name === aiSettings.ollamaModel)) {
      return `${aiSettings.ollamaModel} is not in Ollama any more. Pull it again, or choose another model.`;
    }
    return '';
  }

  /** Counts refreshes, so a slow earlier one (an address that does not answer) cannot overwrite a later result. */
  private refreshSeq = 0;

  async refresh(): Promise<void> {
    const seq = ++this.refreshSeq;
    void userHome().then((h) => (this.home = h));
    let keySet = false;
    try {
      keySet = await anthropicKeyIsSet();
    } catch {
      keySet = false;
    }
    let providers: SavedProvider[] = [];
    let providersLoaded = false;
    const providerKeys: Record<string, boolean> = {};
    try {
      providers = await providersList();
      providersLoaded = true;
      await Promise.all(
        providers.map(async (p) => {
          providerKeys[p.id] = await providerKeyIsSet(p.id).catch(() => false);
        })
      );
    } catch {
      providers = [];
    }
    // After the keys and not waited for: on a Mac the keychain may ask the person first, and while it does, no other
    // key can be read. Their own keys and Ollama don't depend on the answer.
    const signIn = link.refresh();
    void signIn.then(() => accountModels.refresh());
    if (seq !== this.refreshSeq) return;
    this.keySet = keySet;
    this.providers = providers;
    this.providerKeys = providerKeys;
    this.keysRead = true;
    // A provider that was removed is un-chosen, never swapped for another one the person didn't pick (that could
    // send the conversation to a different host). A list that failed to load changes nothing.
    if (
      providersLoaded &&
      aiSettings.provider === 'openai-compatible' &&
      aiSettings.providerId &&
      !providers.some((p) => p.id === aiSettings.providerId)
    ) {
      aiSettings.providerId = '';
      saveAiSettings();
    }
    // After the keys: an Ollama address that does not answer takes seconds to give up.
    let models: OllamaModelInfo[] = [];
    let error = '';
    try {
      await setAllowRemote(aiSettings.allowRemote);
      models = await ollamaList(aiSettings.ollamaUrl);
    } catch (e) {
      error = errorText(e);
    }
    if (seq !== this.refreshSeq) return;
    this.ollamaModels = models;
    this.ollamaError = error;
    if (!error && !models.some((m) => m.name === aiSettings.ollamaModel)) {
      // No choice yet, or the chosen model is gone: the first switched-on model Ollama has, when there is one.
      const installed = aiSettings.ollamaChosen.filter((c) => models.some((m) => m.name === c));
      if (installed.length) aiSettings.ollamaModel = installed[0];
    }
    this.ollamaLoaded = true;
    await this.refreshCapabilities();
    void this.refreshBalances();
    await signIn;
    if (this.usingAccount) void account.refresh();
  }

  async refreshCapabilities(): Promise<void> {
    this.vision = false;
    this.thinking = false;
    this.supportsTools = true;
    if (aiSettings.provider !== 'ollama' || !aiSettings.ollamaModel || this.ollamaError) return;
    try {
      const { capabilities } = await ollamaShow(aiSettings.ollamaUrl, aiSettings.ollamaModel);
      this.vision = capabilities.includes('vision');
      this.thinking = capabilities.includes('thinking');
      this.supportsTools = capabilities.includes('tools');
    } catch {
      // an older Ollama without capabilities: assume a text model that can call tools
    }
  }

  private provider(io?: AccountIO): Provider {
    if (this.usingAccount) {
      const model = this.accountModel;
      if (!model) throw new Error(MODEL_GONE_TEXT);
      return accountProvider(model, io ?? tauriAccountIO(), {
        left: account.listen(),
        waiting: (people) => (this.sharing = people),
        signedOut: () => void link.refresh(),
        gone: () => void accountModels.refresh(true)
      }, this.cacheKey);
    }
    if (aiSettings.provider === 'openai-compatible') {
      const p = this.saved;
      const m = this.savedModel;
      if (!p || !m) throw new Error('Add a provider in Settings → AI providers.');
      const images = this.canSeeImages;
      return openaiProvider(tauriOpenAIIO(), {
        providerId: p.id,
        model: m.id,
        sendsImages: images,
        // PDFs as files only where they may be read: not a text-only model, Editmamei AI or a model on this computer.
        sendsFiles: images && !isEditmameiAiBase(p.base_url) && !isLocalBase(p.base_url),
        // Editmamei AI is Chat Completions only, at its own effort.
        ...(isEditmameiAiBase(p.base_url) ? {} : { api: m.api ?? 'auto', reasoning: m.effort ?? 'default' }),
        // Editmamei AI keeps the newest previews in place (cache-friendly, and the model keeps its "before").
        ...(isEditmameiAiBase(p.base_url) ? { maxImages: EDITMAMEI_AI_MAX_IMAGES } : {}),
        cache: promptCacheFor(p.base_url, m.id)
      });
    }
    if (aiSettings.provider === 'anthropic') {
      return anthropicProvider(tauriAnthropicIO(), aiSettings.anthropicModel);
    }
    if (!this.budget || this.budget.numCtx !== aiSettings.numCtx) this.budget = new ContextBudget(aiSettings.numCtx);
    return ollamaProvider(tauriOllamaIO(aiSettings.ollamaUrl), {
      model: aiSettings.ollamaModel,
      numCtx: aiSettings.numCtx,
      vision: this.vision,
      thinking: this.thinking,
      budget: this.budget,
      onCompacted: () => this.messages.splice(Math.max(this.messages.length - 1, 0), 0, { role: 'notice', text: COMPACT_NOTICE })
    });
  }

  async needsApproval(call: ToolCall): Promise<ApprovalNeed | null> {
    // Bringing a cloud photo here changes nothing the person has, so it asks nothing either.
    if (APP_LOOKS.has(call.name) || call.name === GET_PHOTO_TOOL) return null;
    if (call.name === ADD_PHOTO_TOOL) cloudPhotos.asking(call.id);
    return this.policy.check(call);
  }

  /** The engine's planning tool when the app plans for the model (an open model of Editmamei AI, on Pro), else null. */
  private appPlanner(): string | null {
    return this.usingOpenModel && edition.isPro ? plannerOf((n) => engine.hasTool(n)) : null;
  }

  /** The engine gives a general plan here: without Pro, on an engine that has the planning verb. */
  private get plansInGeneral(): boolean {
    return edition.value === 'free' && !!engine.verbSurface && engine.hasTool(PLAN_VERB);
  }

  /** The engine's schema of an edit's checklist, or null when it keeps none: then the chat has no tools for one. */
  private get listSchema(): Record<string, unknown> | null {
    return engine.verbSurface ? engineList(engine.tools) : null;
  }

  approve(call: ToolCall, signal: AbortSignal): Promise<boolean> {
    return this.policy.ask(call, signal);
  }

  /** The user's answer on an Allow / Deny card. */
  decide(callId: string, name: string, answer: Answer): void {
    this.policy.decide(callId, name, answer);
  }

  /** "Allow all from now on": tools stop asking (Settings > AI providers can turn asking back on) and open questions are answered yes. */
  allowAllTools(): void {
    aiSettings.approvals = 'all';
    saveAiSettings();
    this.policy.allowAllPending();
  }

  /** `era`: the sign-in the turn began under, which its cloud photos go with. */
  private async runTool(call: ToolCall, signal: AbortSignal, runMode: WorkMode, era: Promise<number>): Promise<ToolRun> {
    if (isChatDenied(call.name)) throw new Error(`"${call.name}" is not available in the chat.`);
    const plain = (name: string, args: Record<string, unknown>) => engine.proxyCall({ name, arguments: args }, signal);
    if (call.name === LIST_TOOL || call.name === CHECK_TOOL) {
      if (!this.listSchema) throw new Error(`"${call.name}" is not available in the chat.`);
      return call.name === LIST_TOOL ? keepList(call.args, plain) : checkEdit(call.args, plain);
    }
    if (isCloudTool(call.name)) {
      return cloudPhotos.run(call, {
        era,
        signal,
        editing: isEditing(runMode, this.workMode),
        mayRead: (path) => this.policy.allowFiles([path])
      });
    }
    const { checklist: given, ...asked } = call.args;
    const checklist = this.listSchema ? given : undefined;
    if (call.name === MINDSET_TOOL) {
      const planner = this.appPlanner();
      if (!planner) throw new Error(`"${call.name}" is not available in the chat.`);
      return planWithMindset(
        asked,
        planner,
        plain,
        this.lastPlan,
        isEditing(runMode, this.workMode),
        engine.team?.mindset,
        checklist
      );
    }
    if (call.name === GENERAL_PLAN_TOOL) {
      if (!this.plansInGeneral) throw new Error(`"${call.name}" is not available in the chat.`);
      return generalPlan(asked, plain, checklist);
    }
    // The turn's own mode, or Plan if the person switched to it mid-turn: every tool is offered in both modes, so this
    // is what keeps Plan mode look-only.
    if (planRefuses(engine.tools.find((t) => t.name === call.name), runMode, this.workMode)) {
      throw new Error(
        `Plan mode is on, so "${call.name}" was not run: it can change the photo. Describe this step in the plan instead; the user switches to Edit to carry it out.`
      );
    }
    const raw = await (call.name === PLAN_VERB
      ? callPlanner(call.name, call.args, plain, isEditing(runMode, this.workMode))
      : plain(call.name, call.args));
    const outcome = outcomeFromResult(raw);
    if (!outcome.isError) await this.policy.ran(call);
    const panelUri = engine.tools.find((t) => t.name === call.name)?.panelUri;
    if (!panelUri || outcome.isError) return outcome;
    this.runPanels++;
    return {
      ...outcome,
      panel: {
        uri: panelUri,
        toolName: call.name,
        input: call.args,
        result: { content: raw.content as unknown[], structuredContent: raw.structuredContent }
      }
    };
  }

  /** A tool call from a panel: refused when the chat denies it, asked about like a model call, then sent. */
  async panelToolCall(params: { name: string; arguments?: Record<string, unknown> }, panelId = 'panel') {
    // Cloud photos are for the chat alone: no panel has a use for them.
    if (isChatDenied(params.name) || isCloudTool(params.name)) {
      return { isError: true, content: [{ type: 'text', text: `"${params.name}" is not available in the chat.` }] };
    }
    if (planRefuses(engine.tools.find((t) => t.name === params.name), this.workMode, this.workMode)) {
      return { isError: true, content: [{ type: 'text', text: `Plan mode is on, so "${params.name}" was not run: it can change the photo.` }] };
    }
    // One open question per panel: a second request while one waits is refused, not stacked.
    if (this.panelPending.has(panelId)) {
      return { isError: true, content: [{ type: 'text', text: 'The panel already has a question waiting. Answer it first.' }] };
    }
    const call: ToolCall = { id: crypto.randomUUID(), name: params.name, args: params.arguments ?? {} };
    const asking = new AbortController();
    this.panelPending.set(panelId, asking);
    let ok: boolean;
    try {
      ok = await gatePanelCall(
      call,
      {
        needsApproval: (c) => this.needsApproval(c),
        approve: (c, s) => this.approve(c, s),
        show: (card) => {
          this.panelCards.push(card);
          return () => {
            this.panelCards = this.panelCards.filter((c) => c.callId !== card.callId);
          };
        }
      },
      asking.signal
      );
    } finally {
      this.panelPending.delete(panelId);
    }
    if (!ok) return { isError: true, content: [{ type: 'text', text: 'The user declined this action.' }] };
    // The person may have switched to Plan mode while the card was open.
    if (planRefuses(engine.tools.find((t) => t.name === params.name), this.workMode, this.workMode)) {
      return { isError: true, content: [{ type: 'text', text: `Plan mode is on, so "${params.name}" was not run: it can change the photo.` }] };
    }
    const result = await engine.proxyCall({ name: params.name, arguments: params.arguments });
    if (!result.isError) await this.policy.ran(call);
    return result;
  }

  /** The provider and model the chat is set to, as the usage counts name them. */
  private target(): ModelRef | null {
    return chatTarget(aiSettings, this.savedTarget);
  }

  /** `era`: the sign-in the turn is for, asked before the waits below, in which someone else may sign in. */
  private async runLoop(era: Promise<number> = signInEra()): Promise<void> {
    this.busy = true;
    this.lastPlan.newMessage();
    const abort = new AbortController();
    this.abort = abort;
    this.onAccount = this.usingAccount;
    const io = this.onAccount ? tauriAccountIO(era) : undefined;
    const from = this.messages.length;
    const mode = this.workMode;
    const target = this.target();
    const key = this.modelKey;
    this.runPanels = 0;
    let end: TurnEnd = 'error';
    let sent = true;
    try {
      await engine.ready();
      // Which editor's tools to offer depends on whether Photoshop is installed (asked once per engine start).
      await engine.checkEditors();
      // A message sent before the app knew: nothing goes to the model without an editor.
      await engine.lookForEditor();
      if (this.editorBlocker) {
        sent = false;
        throw new Error('There is no photo editor to work in yet, so the AI has not seen this message. It goes along with your next one.');
      }
      const provider = this.provider(io);
      this.turnOpen = this.usingOpenModel;
      const hosted = provider.id !== 'ollama';
      // The same tools in Plan and Edit mode; runTool refuses a call that could change the photo in Plan mode. They load
      // by family: the model starts with the core and loads the rest as a request needs them (families.ts).
      const offered = toolsOnPlan(chatTools(engine.tools, { photoshopFound: engine.photoshopFound }), edition.value);
      noteModeChange(this.messages, mode);
      let toolsOf: (() => ToolCatalog) | undefined;
      let appPlans = false;
      let inGeneral = false;
      let small = false;
      let checklist = '';
      // A model without tool support would answer 400 to a request that lists tools: send none.
      if (!this.warning) {
        const saved = provider.id === 'openai-compatible';
        const view = toolView(saved ? 'saved' : hosted ? 'hosted' : 'local', this.usingOpenModel, aiSettings.editmameiAiLightTools);
        let specs = toolSpecsForView(offered, view);
        // Editmamei AI with mindsets: the app plans (one plain tool, always loaded) in place of the op-based planning tools.
        appPlans = !!this.appPlanner() && specs.some((t) => HIDDEN_FOR_APP_PLANNING.has(t.name));
        if (appPlans) specs = [
          ...specs.filter((t) => !HIDDEN_FOR_APP_PLANNING.has(t.name)),
          this.appPlanner() === PLAN_VERB ? MINDSET_TOOL_SPEC_VERBS : MINDSET_TOOL_SPEC
        ];
        inGeneral = this.plansInGeneral;
        if (inGeneral) specs = [...specs, GENERAL_PLAN_SPEC];
        // Every edit gets a checklist and a check, on every plan and with every model.
        const list = this.listSchema;
        if (list) {
          specs = specs.map((s) => (s.name === MINDSET_TOOL || s.name === GENERAL_PLAN_TOOL ? withList(s, list) : s));
          specs = [...specs, listSpec(list), CHECK_SPEC];
          checklist = checklistPrompt(
            appPlans ? MINDSET_TOOL : inGeneral ? GENERAL_PLAN_TOOL : specs.some((s) => s.name === PLAN_VERB) ? PLAN_VERB : null
          );
        }
        specs = [...specs, ...CLOUD_SPECS];
        // Editmamei AI's open models fill in only the settings a tool requires: they get small tools, each one action with
        // every setting required, in place of the verbs those replace (small-tools.ts).
        toolsOf = () => {
          const withSmall = smallToolsFor(specs, {
            editmameiAi: this.usingOpenModel,
            verbSurface: !!engine.verbSurface,
            // Of the photo this chat works on, which a step of this turn may have opened in another editor.
            liveFilters: (editorInChat(this.messages) ?? engine.editor) === 'GIMP'
          });
          small = withSmall.small;
          return buildCatalog(withSmall.specs, {
            gimp: prefersGimp(
              engine.tools.map((t) => t.name),
              engine.photoshopFound
            ),
            extraCore: [...(appPlans ? [MINDSET_TOOL] : []), ...(inGeneral ? [GENERAL_PLAN_TOOL] : []), ...(checklist ? [LIST_TOOL, CHECK_TOOL] : []), ...CLOUD_SPECS.map((s) => s.name), ...withSmall.alwaysLoaded],
            verbFamilies: engine.verbSurface ? verbFamilies(engine.tools) : undefined
          });
        };
      }
      // Every provider: name a private folder for temporary files, so a model never picks a public one, and the folder
      // where files the user asks for are saved.
      const workDir = await chatWorkDir();
      const saveDir = await chatExportDir(aiSettings.exportDir);
      const catalog = toolsOf?.();
      end = await runTurn(
        this.messages,
        {
          provider,
          tools: [],
          ...(catalog ? { catalog: small ? toolsOf : catalog } : {}),
          system: systemPrompt({
            canSeeImages: provider.sendsImages,
            editor: engine.verbSurface ? null : engine.hasTool('ps_ping') ? 'Photoshop' : 'GIMP'
          }) + (catalog ? `

${catalogText(catalog)}` : '') + (small ? `

${SMALL_TOOLS_NOTE}` : '') + (appPlans ? `

${MINDSET_PROMPT}` : '') + (inGeneral ? `

${GENERAL_PLAN_PROMPT}` : '') + (checklist ? `

${checklist}` : '') + (workDir ? `

${workDirLine(workDir)}` : '') + `

${workFolderLine(aiSettings.workFolder)}` + (catalog ? `

${CLOUD_PHOTOS_PROMPT}` : '') + (saveDir ? `

${exportDirLine(saveDir)}` : '') + (engine.loadedEditors.includes('photocraft') && !engine.absentEditors.includes('photocraft') ? `

${PHOTOCRAFT_SAVES_LINE}` : ''),
          thinkingModel: !hosted && this.thinking,
          ...(this.metered ? { maxSteps: METERED_MAX_STEPS, maxFailures: METERED_MAX_FAILURES } : {}),
          ...(small ? { smallTools: true } : {}),
          runTool: (c, s) => this.runTool(c, s, mode, era),
          // A call Plan mode refuses is never asked about: runTool turns it down straight away.
          needsApproval: (c) =>
            !APP_LOOKS.has(c.name) && planRefuses(engine.tools.find((t) => t.name === c.name), mode, this.workMode) ? null : this.needsApproval(c),
          approve: (c, s) => this.approve(c, s),
          onUsage: (u) => {
            this.contextTokens = contextUsed(u);
            this.contextFrom = key;
            this.lastCache = { input: u.input, ...(u.cached !== undefined ? { cached: u.cached } : {}) };
          }
        },
        abort.signal
      );
    } catch (e) {
      this.messages.push({ role: 'notice', text: errorText(e) });
    } finally {
      this.abort = null;
      this.busy = false;
      this.turnOpen = null;
      this.sharing = null;
      const { steps, toolCalls } = countRun(this.messages, from);
      reportRun({
        mode,
        end: sent ? end : null,
        steps,
        toolCalls,
        panels: this.runPanels,
        target: sent ? target : null,
        ...(end === 'error' ? { errorMessage: lastReplyError(this.messages, from) } : {})
      });
      // A finished Plan-mode turn whose reply lays out a plan is the one "Go ahead" carries out.
      const last = this.messages.at(-1);
      if (mode === 'plan' && end === 'done' && last?.role === 'assistant' && isPlanReply(last.text)) last.planned = true;
      for (const m of this.queued.splice(0)) this.messages.push(m);
      this.history.turnEnded();
      if (this.usingEditmameiKey) void this.refreshBalances();
      if (this.usingAccount) void account.refresh();
      const next = nextQueued(this.pending, end, this.steerTo);
      this.steerTo = null;
      if (next !== null) void this.sendByItself(next, end);
    }
  }

  /** "Go ahead" shows under the last reply only when it is a plan from a finished Plan-mode turn. */
  get offersGoAhead(): boolean {
    const last = this.messages.at(-1);
    return this.workMode === 'plan' && !this.busy && !this.blocker && last?.role === 'assistant' && last.planned === true;
  }

  /** After a plan: switch to Edit and ask the assistant to carry the plan out. */
  async goAhead(): Promise<void> {
    if (this.busy) return;
    this.workMode = 'edit';
    if (!this.blocker) bump({ name: 'go_ahead' });
    await this.send('Go ahead with that plan.');
  }

  /** Keeps a message typed while a turn runs; it is sent when the turn ends. */
  enqueue(text: string, attachments: readonly Attachment[] = []): number | null {
    const t = text.trim();
    if (!t && !attachments.length) return null;
    const id = this.nextQueuedId++;
    this.pending.push({ id, text: t, attachments: [...attachments], era: signInEra() });
    return id;
  }

  removeQueued(id: number): void {
    this.pending = this.pending.filter((m) => m.id !== id);
    if (this.steerTo === id) this.steerTo = null;
  }

  /** "Send now": stops the running turn and sends this queued message as soon as it has stopped. */
  steer(id: number): void {
    if (!this.pending.some((m) => m.id === id)) return;
    if (!this.busy) {
      void this.sendQueued(id);
      return;
    }
    // The person says so now, whoever wrote it.
    this.pending = this.pending.map((m) => (m.id === id ? { ...m, held: false, era: signInEra() } : m));
    this.steerTo = id;
    this.stop();
  }

  /**
   * Sends this message now that a turn has ended, or the next one that may go. One that was typed under another sign-in than there is
   * now is held: this window may not have heard yet that someone else signed in.
   */
  private async sendByItself(first: number, end: TurnEnd): Promise<void> {
    for (let id: number | null = first; id !== null; id = nextQueued(this.pending, end, null)) {
      const { era } = this.pending.find((m) => m.id === id) ?? {};
      const same = await Promise.all([era, signInEra()]).then(([typed, now]) => typed === now, () => false);
      const m = this.pending.find((m) => m.id === id);
      if (same && m && !m.held) return this.sendQueued(id, era);
      // "Send now" meanwhile gives it another number, and that one was not compared.
      this.pending = this.pending.map((m) => (m.id === id && m.era === era ? { ...m, held: true } : m));
      if (this.busy) return;
    }
  }

  /** Sends one queued message, unless a turn runs or the chat cannot send (it then stays queued). */
  private async sendQueued(id: number, era?: Promise<number>): Promise<void> {
    if (this.busy || this.blocker) return;
    const i = this.pending.findIndex((m) => m.id === id);
    if (i < 0) return;
    const [m] = this.pending.splice(i, 1);
    await this.send(m.text, m.attachments, era);
  }

  /** Sends what the user typed, with any files they attached. `era`: the sign-in it is for, if not the one there is now. */
  async send(text: string, attachments: readonly Attachment[] = [], era?: Promise<number>): Promise<void> {
    const t = text.trim();
    if ((!t && !attachments.length) || this.busy || this.blocker) return;
    const ctx = this.panelContext;
    this.panelContext = null;
    if (ctx) this.messages.push({ role: 'user', text: ctx.text, images: ctx.images, fromPanel: true });
    if (attachments.length) {
      // The person handed these files over: the model may read each one (only it) without asking again.
      this.policy.allowFiles(attachments.flatMap((a) => (a.path && !a.pasted ? [a.path] : [])));
      const m = composeMessage(t, attachments, this.canSeeImages);
      this.messages.push({
        role: 'user',
        text: m.text,
        ...(m.images.length ? { images: m.images } : {}),
        ...(m.documents.length ? { documents: m.documents } : {}),
        shown: t,
        attachments: m.chips
      });
    } else {
      this.messages.push({ role: 'user', text: t });
    }
    await this.runLoop(era);
  }

  private blocksOf(content: unknown, fallbackText: string) {
    const blocks = sanitizeBlocks(content);
    const text = blocks
      .map((b) => (b.type === 'text' ? b.text : ''))
      .filter(Boolean)
      .join('\n');
    const images = blocks.flatMap((b) => (b.type === 'image' ? [{ data: b.data, mimeType: b.mimeType }] : []));
    return { text: text || fallbackText, images };
  }

  /** updateModelContext: kept for the next user turn (MCP Apps semantics), not a turn by itself. */
  panelModelContext(content: unknown): void {
    this.panelContext = this.blocksOf(content, 'The user sent an update from the panel.');
  }

  /** ui/message: the only panel call that starts a turn (queued, without one, while another turn runs). */
  async fromPanel(content: unknown, fallbackText: string): Promise<void> {
    const { text, images } = this.blocksOf(content, fallbackText);
    const msg: ChatMsg = { role: 'user', text, images, fromPanel: true };
    if (this.busy) {
      this.queued.push(msg);
      return;
    }
    if (this.blocker) {
      this.messages.push(msg);
      return;
    }
    this.messages.push(msg);
    await this.runLoop();
  }

  /** Someone signs in or out: what waits was typed before that, and would go out by itself for whoever is signed in by then. */
  holdQueue(): void {
    this.pending = this.pending.map((m) => ({ ...m, held: true }));
    this.steerTo = null;
  }

  /** The person signs out, or someone signs in: a turn their account pays for ends here, whatever the picker says now. */
  stopAccountTurn(): void {
    this.holdQueue();
    if (this.busy && this.onAccount) this.stop();
  }

  stop(): void {
    this.abort?.abort();
    for (const a of this.panelPending.values()) a.abort();
  }

  /** The saved chat this conversation is, or null. */
  get savedId(): string | null {
    void this.savedTick; // The id comes with the first save: who shows it follows that.
    return this.history.id;
  }

  /** Writes a turn that still waits to be saved. */
  saveNow(): Promise<void> {
    return this.history.settle();
  }

  /** Replaces the conversation with a saved chat and continues from there (the provider and model stay as they are). */
  async openSaved(id: string): Promise<void> {
    if (this.busy) throw new Error('Wait for the reply to finish, or stop it, before opening another chat.');
    const messages = restoreChat(await chatLoad(id));
    if (!messages.length) throw new Error('That chat is empty.');
    if (this.busy) return;
    this.clear();
    this.messages = messages;
    this.history.adopt(id);
  }

  /** The saved copy of this conversation was deleted (or every saved chat was): it is not saved again until a new or opened chat. */
  detachHistory(deletedId?: string): void {
    if (deletedId === undefined || deletedId === this.history.id) this.history.detach();
  }

  clear(): void {
    this.history.reset();
    this.cacheKey = crypto.randomUUID();
    this.historyError = '';
    this.stop();
    this.queued = [];
    this.pending = [];
    this.steerTo = null;
    this.panelContext = null;
    this.policy.clear();
    this.lastPlan.clear();
    cloudPhotos.forget();
    this.budget = null;
    this.panelCards = [];
    this.messages = [];
    this.contextTokens = null;
    this.lastCache = null;
  }
}

export const chat = new ChatStore();
