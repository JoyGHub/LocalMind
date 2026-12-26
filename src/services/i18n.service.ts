type LocaleKey =
  | 'settingsTitle'
  | 'settingsSubtitle'
  | 'saveButton'
  | 'saveSuccess'
  | 'saveError'
  | 'tabGeneral'
  | 'tabInstructions'
  | 'tabInstructionsSubtitle'
  | 'tabModel'
  | 'tabChat'
  | 'tabAppearance'
  | 'tabMemory'
  | 'tabMemories'
  | 'tabMemoriesSubtitle'
  | 'memorySaveTitle'
  | 'memorySaveDescription'
  | 'memoryReadTitle'
  | 'memoryReadDescription'
  | 'memorySavedTitle'
  | 'memorySavedDescription'
  | 'memoryLoading'
  | 'memoryEmpty'
  | 'memoryLoadError'
  | 'memoryDeleteError'
  | 'memoryDeleteLabel'
  | 'memoryClearAllLabel'
  | 'memoryClearError'
  | 'tabFiles'
  | 'settingTitleDefaultModel'
  | 'settingDescriptionDefaultModel'
  | 'settingTitleInstructions'
  | 'settingDescriptionInstructions'
  | 'instructionLabel'
  | 'addInstruction'
  | 'deleteInstruction'
  | 'emptyInstructions'
  | 'settingTitleContextLength'
  | 'settingDescriptionContextLength'
  | 'settingTitleTemperature'
  | 'settingDescriptionTemperature'
  | 'settingTitleTopP'
  | 'settingDescriptionTopP'
  | 'settingTitleTopK'
  | 'settingDescriptionTopK'
  | 'settingTitleTheme'
  | 'settingDescriptionTheme'
  | 'themeModeSystem'
  | 'themeModeSystemDesc'
  | 'themeModeLight'
  | 'themeModeLightDesc'
  | 'themeModeDark'
  | 'themeModeDarkDesc'
  | 'settingTitleLanguage'
  | 'settingDescriptionLanguage'
  | 'settingTitleUnitSystem'
  | 'settingDescriptionUnitSystem'
  | 'unitSystemMetric'
  | 'unitSystemImperial'
  | 'settingTitleDesktopNotifications'
  | 'settingDescriptionDesktopNotifications'
  | 'settingTitleSendShortcut'
  | 'settingDescriptionSendShortcut'
  | 'sendShortcutEnter'
  | 'sendShortcutCtrlEnter'
  | 'sendShortcutCmdEnter'
  | 'settingTitleGeolocation'
  | 'settingDescriptionGeolocation'
  | 'settingTitleInteractiveWidgets'
  | 'settingDescriptionInteractiveWidgets'
  | 'settingTitleCloudPrivacyBadge'
  | 'settingDescriptionCloudPrivacyBadge'
  | 'settingTitleSnowfall'
  | 'settingDescriptionSnowfall'
  | 'snowfallModeSeasonal'
  | 'snowfallModeAlways'
  | 'snowfallModeOff'
  | 'snowfallStatusInactive'
  | 'snowfallAmountLabel'
  | 'permissionStatusGranted'
  | 'permissionStatusDenied'
  | 'permissionStatusPrompt'
  | 'permissionStatusUnsupported'
  | 'permissionRequestButton'
  | 'permissionDeniedHint'
  | 'geolocationTestButton'
  | 'settingTitleAccentColor'
  | 'settingDescriptionAccentColor'
  | 'settingTitleMaxTokens'
  | 'settingDescriptionMaxTokens'
  | 'sectionCompaction'
  | 'settingTitleAutoCompact'
  | 'settingDescriptionAutoCompact'
  | 'settingTitleAutoCompactCloud'
  | 'settingDescriptionAutoCompactCloud'
  | 'settingTitleAutoCompactThreshold'
  | 'settingDescriptionAutoCompactThreshold'
  | 'settingTitleCompactionModel'
  | 'settingDescriptionCompactionModel';

interface LocaleStrings {
  [key: string]: Record<LocaleKey, string>;
}

const translations: LocaleStrings = {
  English: {
    settingsTitle: 'Settings',
    settingsSubtitle: 'Customize your LocalMind experience',
    saveButton: 'Save Changes',
    saveSuccess: 'Settings saved successfully.',
    saveError: 'Failed to save settings. Please try again.',
    tabGeneral: 'General',
    tabInstructions: 'Instructions',
    tabInstructionsSubtitle: 'Custom instructions for chats',
    tabModel: 'Model & Inference',
    tabChat: 'Chat',
    tabAppearance: 'Appearance',
    tabMemory: 'Context & Memory',
    tabMemories: 'Memories',
    tabMemoriesSubtitle: 'Saved facts and preferences',
    tabFiles: 'Files & Attachments',
    memorySaveTitle: 'Save memories',
    memorySaveDescription: 'Allow the assistant to save useful facts and preferences for future conversations.',
    memoryReadTitle: 'Read memories',
    memoryReadDescription: 'Allow the assistant to read saved memories when they may help answer a question.',
    memorySavedTitle: 'Saved memories',
    memorySavedDescription: 'Review and delete anything the assistant has saved.',
    memoryLoading: 'Loading memories...',
    memoryEmpty: 'No memories saved yet.',
    memoryLoadError: 'Memories could not be loaded. Please try again.',
    memoryDeleteError: 'This memory could not be deleted. Please try again.',
    memoryDeleteLabel: 'Delete memory',
    memoryClearAllLabel: 'Clear All',
    memoryClearError: 'Saved memories could not be cleared. Please try again.',
    settingTitleDefaultModel: 'Default Model',
    settingDescriptionDefaultModel: 'Model used for new conversations.',
    settingTitleInstructions: 'Instructions',
    settingDescriptionInstructions: 'Instructions included with each chat request',
    instructionLabel: 'Instruction',
    addInstruction: 'Add instruction',
    deleteInstruction: 'Delete instruction',
    emptyInstructions: 'No instructions yet. Add one to guide the model.',
    settingTitleContextLength: 'Context Length',
    settingDescriptionContextLength: 'Maximum context window sent to the model.',
    settingTitleTemperature: 'Randomness',
    settingDescriptionTemperature: 'Controls randomness in model responses.',
    settingTitleTopP: 'Nucleus Sampling',
    settingDescriptionTopP: 'Probability mass to sample from for each token.',
    settingTitleTopK: 'Top Candidates',
    settingDescriptionTopK: 'Number of highest-probability tokens to consider.',
    settingTitleTheme: 'Theme',
    settingDescriptionTheme: 'Choose how LocalMind looks on your screen',
    themeModeSystem: 'System',
    themeModeSystemDesc: 'Follows your OS appearance automatically',
    themeModeLight: 'Light',
    themeModeLightDesc: 'Crisp light palette for bright rooms',
    themeModeDark: 'Dark',
    themeModeDarkDesc: 'Warm low-glare charcoal designed for night comfort',
    settingTitleLanguage: 'Language',
    settingDescriptionLanguage: 'Preferred UI language',
    settingTitleUnitSystem: 'Default Unit System',
    settingDescriptionUnitSystem: 'Preferred units for weather results and assistant responses.',
    unitSystemMetric: 'Metric (°C, km, m, kg)',
    unitSystemImperial: 'Imperial (°F, mi, ft, lb)',
    settingTitleDesktopNotifications: 'Desktop Notifications',
    settingDescriptionDesktopNotifications: 'Show a browser notification when a response finishes while this tab is in the background.',
    settingTitleSendShortcut: 'Send Message Shortcut',
    settingDescriptionSendShortcut: 'Choose which keyboard shortcut sends your message from the composer.',
    sendShortcutEnter: 'Enter (Shift + Enter for new line)',
    sendShortcutCtrlEnter: 'Ctrl + Enter (Enter for new line)',
    sendShortcutCmdEnter: 'Cmd + Enter (Enter for new line)',
    settingTitleGeolocation: 'Browser Geolocation',
    settingDescriptionGeolocation: 'Allow the assistant to request your approximate location via the browser geolocation tool.',
    settingTitleInteractiveWidgets: 'Interactive Widgets',
    settingDescriptionInteractiveWidgets: 'Allow the assistant to render custom interactive HTML/CSS/JS widgets inside an isolated offline sandbox.',
    settingTitleCloudPrivacyBadge: 'Cloud Privacy Warning',
    settingDescriptionCloudPrivacyBadge: 'Show the warning icon in the composer when using a cloud model.',
    settingTitleSnowfall: 'Holiday Snowfall',
    settingDescriptionSnowfall: 'Show a snowfall effect during the holiday season.',
    snowfallModeSeasonal: 'Seasonal (Dec 1 - Jan 6)',
    snowfallModeAlways: 'Always on',
    snowfallModeOff: 'Off',
    snowfallStatusInactive: 'Off-season. Activates Dec 1 - Jan 6',
    snowfallAmountLabel: 'Snowfall Amount',
    permissionStatusGranted: 'Allowed',
    permissionStatusDenied: 'Blocked',
    permissionStatusPrompt: 'Ask on use',
    permissionStatusUnsupported: 'Unsupported',
    permissionRequestButton: 'Request permission',
    permissionDeniedHint: 'Blocked in browser site settings.',
    geolocationTestButton: 'Test location',
    settingTitleAccentColor: 'Accent Color',
    settingDescriptionAccentColor: 'Pick a highlight color for the interface',
    settingTitleMaxTokens: 'Output Length',
    settingDescriptionMaxTokens: 'Maximum tokens to generate per response.',
    sectionCompaction: 'Conversation Compacting',
    settingTitleAutoCompact: 'Auto-compact (local models)',
    settingDescriptionAutoCompact: 'Automatically summarize older turns before sending when context reaches the threshold.',
    settingTitleAutoCompactCloud: 'Auto-compact (cloud models)',
    settingDescriptionAutoCompactCloud: 'Allow automatic compaction when the compaction model runs on Ollama Cloud.',
    settingTitleAutoCompactThreshold: 'Auto-compact threshold',
    settingDescriptionAutoCompactThreshold: 'Percentage of the context window that triggers automatic compaction.',
    settingTitleCompactionModel: 'Compaction model',
    settingDescriptionCompactionModel: 'Model used to generate conversation summaries.',
  },
  Romanian: {
    settingsTitle: 'Setări',
    settingsSubtitle: 'Personalizează experiența LocalMind',
    saveButton: 'Salvează modificările',
    saveSuccess: 'Setările au fost salvate cu succes.',
    saveError: 'Setările nu au putut fi salvate. Încearcă din nou.',
    tabGeneral: 'General',
    tabInstructions: 'Instrucțiuni',
    tabInstructionsSubtitle: 'Instrucțiuni personalizate pentru chat',
    tabModel: 'Model & Inferență',
    tabChat: 'Chat',
    tabAppearance: 'Aspect',
    tabMemory: 'Context & Memorie',
    tabMemories: 'Memorii',
    tabMemoriesSubtitle: 'Informații și preferințe salvate',
    tabFiles: 'Fișiere & Atașamente',
    memorySaveTitle: 'Salvează amintiri',
    memorySaveDescription: 'Permite asistentului să salveze informații și preferințe utile pentru conversațiile viitoare.',
    memoryReadTitle: 'Citește amintirile',
    memoryReadDescription: 'Permite asistentului să citească amintirile salvate atunci când ajută la răspuns.',
    memorySavedTitle: 'Amintiri salvate',
    memorySavedDescription: 'Verifică și șterge amintirile salvate de asistent.',
    memoryLoading: 'Se încarcă amintirile...',
    memoryEmpty: 'Nu există amintiri salvate.',
    memoryLoadError: 'Amintirile nu au putut fi încărcate. Încearcă din nou.',
    memoryDeleteError: 'Această amintire nu a putut fi ștearsă. Încearcă din nou.',
    memoryDeleteLabel: 'Șterge amintirea',
    memoryClearAllLabel: 'Șterge tot',
    memoryClearError: 'Amintirile salvate nu au putut fi șterse. Încearcă din nou.',
    settingTitleDefaultModel: 'Model implicit',
    settingDescriptionDefaultModel: 'Model folosit pentru conversații noi',
    settingTitleInstructions: 'Instrucțiuni',
    settingDescriptionInstructions: 'Instrucțiuni incluse în fiecare solicitare de chat',
    instructionLabel: 'Instrucțiunea',
    addInstruction: 'Adaugă instrucțiune',
    deleteInstruction: 'Șterge instrucțiunea',
    emptyInstructions: 'Nu există instrucțiuni. Adaugă una pentru a ghida modelul.',
    settingTitleContextLength: 'Lungime context',
    settingDescriptionContextLength: 'Fereastra de context trimisă modelului',
    settingTitleTemperature: 'Aleatorietate',
    settingDescriptionTemperature: 'Controlează aleatorietatea răspunsurilor',
    settingTitleTopP: 'Eșantionare nucleus',
    settingDescriptionTopP: 'Masa de probabilitate pentru eșantionare',
    settingTitleTopK: 'Candidați principali',
    settingDescriptionTopK: 'Numărul de tokeni cu cea mai mare probabilitate',
    settingTitleTheme: 'Temă',
    settingDescriptionTheme: 'Alege cum arată LocalMind pe ecran',
    themeModeSystem: 'Sistem',
    themeModeSystemDesc: 'Urmează automat aspectul sistemului de operare',
    themeModeLight: 'Luminos',
    themeModeLightDesc: 'Paletă luminoasă clară pentru camere bine luminate',
    themeModeDark: 'Întunecat',
    themeModeDarkDesc: 'Cărbune cald cu strălucire redusă pentru confort noaptea',
    settingTitleLanguage: 'Limbă',
    settingDescriptionLanguage: 'Limbă preferată pentru UI',
    settingTitleUnitSystem: 'Sistem de unități implicit',
    settingDescriptionUnitSystem: 'Unitățile preferate pentru meteo și răspunsurile asistentului.',
    unitSystemMetric: 'Metric (°C, km, m, kg)',
    unitSystemImperial: 'Imperial (°F, mi, ft, lb)',
    settingTitleDesktopNotifications: 'Notificări desktop',
    settingDescriptionDesktopNotifications: 'Afișează o notificare în browser când răspunsul se finalizează în fundal.',
    settingTitleSendShortcut: 'Scurtătură trimitere mesaj',
    settingDescriptionSendShortcut: 'Alege ce combinație de taste trimite mesajul din caseta de introducere.',
    sendShortcutEnter: 'Enter (Shift + Enter pentru linie nouă)',
    sendShortcutCtrlEnter: 'Ctrl + Enter (Enter pentru linie nouă)',
    sendShortcutCmdEnter: 'Cmd + Enter (Enter pentru linie nouă)',
    settingTitleGeolocation: 'Geolocație browser',
    settingDescriptionGeolocation: 'Permite asistentului să solicite locația ta aproximativă prin instrumentul de geolocație.',
    settingTitleInteractiveWidgets: 'Widgeturi interactive',
    settingDescriptionInteractiveWidgets: 'Permite asistentului să afișeze widgeturi interactive HTML/CSS/JS personalizate într-un sandbox izolat offline.',
    settingTitleCloudPrivacyBadge: 'Avertisment confidențialitate cloud',
    settingDescriptionCloudPrivacyBadge: 'Afișează pictograma de avertizare în caseta de introducere când folosești un model cloud.',
    settingTitleSnowfall: 'Ninsoare de sărbători',
    settingDescriptionSnowfall: 'Afișează efectul de ninsoare în perioada sărbătorilor.',
    snowfallModeSeasonal: 'Sezonier (1 dec. - 6 ian.)',
    snowfallModeAlways: 'Mereu activ',
    snowfallModeOff: 'Oprit',
    snowfallStatusInactive: 'În afara sezonului. Se activează 1 dec. - 6 ian.',
    snowfallAmountLabel: 'Cantitate ninsoare',
    permissionStatusGranted: 'Permis',
    permissionStatusDenied: 'Blocat',
    permissionStatusPrompt: 'Întreabă la utilizare',
    permissionStatusUnsupported: 'Neacceptat',
    permissionRequestButton: 'Solicită permisiune',
    permissionDeniedHint: 'Blocat în setările site-ului din browser.',
    geolocationTestButton: 'Testează locația',
    settingTitleAccentColor: 'Culoare accent',
    settingDescriptionAccentColor: 'Alege o culoare de evidențiere',
    settingTitleMaxTokens: 'Lungime răspuns',
    settingDescriptionMaxTokens: 'Numărul maxim de tokeni per răspuns',
    sectionCompaction: 'Compactarea conversației',
    settingTitleAutoCompact: 'Compactare automată (modele locale)',
    settingDescriptionAutoCompact: 'Rezumă automat mesajele mai vechi înainte de trimitere când contextul atinge pragul.',
    settingTitleAutoCompactCloud: 'Compactare automată (modele cloud)',
    settingDescriptionAutoCompactCloud: 'Permite compactarea automată când modelul de compactare rulează pe Ollama Cloud.',
    settingTitleAutoCompactThreshold: 'Prag de compactare automată',
    settingDescriptionAutoCompactThreshold: 'Procentul din fereastra de context care declanșează compactarea automată.',
    settingTitleCompactionModel: 'Model pentru compactare',
    settingDescriptionCompactionModel: 'Modelul folosit pentru generarea rezumatelor conversației.',
  },
};

export function t(key: LocaleKey, language: string) {
  const locale = translations[language] || translations.English;
  return locale[key] || translations.English[key] || key;
}
