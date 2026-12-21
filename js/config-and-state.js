/* =====================================================================
 * 模組 1：預設設定與 Storage Key 工廠
 * ===================================================================== */
function getSystemTodayParts() {
    const now = new Date();
    return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
}

function parseCalendarYMD(raw) {
    const m = String(raw || '').trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const utc = new Date(Date.UTC(y, mo - 1, d));
    if (utc.getUTCFullYear() !== y || utc.getUTCMonth() + 1 !== mo || utc.getUTCDate() !== d) return null;
    return { y, m: mo, d };
}

function addCalendarDays(parts, offsetDays) {
    const base = parts || getSystemTodayParts();
    const utc = new Date(Date.UTC(base.y, base.m - 1, base.d + Number(offsetDays || 0)));
    return { y: utc.getUTCFullYear(), m: utc.getUTCMonth() + 1, d: utc.getUTCDate() };
}

const formatFullDateSlash = p => `${p.y}/${String(p.m).padStart(2, '0')}/${String(p.d).padStart(2, '0')}`;
const formatFullDateIso = p => `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
const formatShortDateDDMM = p => `${String(p.d).padStart(2, '0')}/${String(p.m).padStart(2, '0')}`;

function buildDefaultTodayDayList() {
    const today = getSystemTodayParts();
    return [{ dayLabel: 'Day 1', date: formatShortDateDDMM(today), fullDate: formatFullDateSlash(today) }];
}

const DEFAULT_TRIP_CONFIG = {
    tripId: 'trip_2026_demo',
    tripTitle: '旅行開支紀錄',
    tripSubtitle: '',
    periodLabel: formatFullDateSlash(getSystemTodayParts()),
    baseCurrency: 'HKD',
    baseCurrencySymbol: '$',
    foreignCurrency: 'JPY',
    foreignCurrencySymbol: '¥',
    defaultRate100ToBase: 5.10,
    members: ['Kaho', 'Dicken', 'Jason'],
    memberShares: { Kaho: 1, Dicken: 1, Jason: 1 },
    defaultSplitMode: 'all',
    defaultSplitMembers: ['Kaho', 'Dicken', 'Jason'],
    defaultPayer: 'Kaho',
    days: buildDefaultTodayDayList(),
    categories: ['交通', '門票', '用餐', '其他'],
    resetPasscode: '0000',
    exportFilePrefix: 'trip-expenses',
    defaultGasWebAppUrl: 'https://script.google.com/macros/s/AKfycbzv-cCIABLSgOWrv3q9LyPrcra63yzWKZH7D7M8F4JLrO8LfogeVPyqJlFNfCM-zHvp8g/exec'
};

const GLOBAL_TRIPS_REGISTRY_KEY = 'universal_expense_trips_registry_v1';
const GLOBAL_ACTIVE_TRIP_ID_KEY = 'universal_expense_active_trip_id_v1';
const THEME_STORAGE_KEY = 'universal_expense_theme_mode_v1';
const PARENT_THEME_STORAGE_KEY = 'tokyo_theme_mode';

const sanitizeTripId = (raw, fallback = '') => String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_') || String(fallback || '').trim();
const escapeHtmlAttr = (str) => String(str || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const parseIsoTs = (iso) => (!iso || typeof iso !== 'string') ? NaN : Date.parse(iso.trim());

function buildStorageKeysForTrip(tripId) {
    const ns = sanitizeTripId(tripId, 'default_trip');
    return {
        expenses: `${ns}_expenses_list_v1`,
        rate: `${ns}_rate_foreign100_v1`,
        tombstones: `${ns}_deleted_tombstones_v1`,
        pendingEdited: `${ns}_pending_edited_ids_v1`,
        pendingCloudDelete: `${ns}_pending_cloud_delete_ids_v1`,
        localCleared: `${ns}_local_cleared_flag_v1`,
        restoredGuard: `${ns}_restored_guard_flag_v1`,
        importedGuard: `${ns}_restored_guard_flag_v1_imported`,
        vaultItems: `${ns}_local_shadow_vault_v1`,
        vaultLogs: `${ns}_local_op_logs_v1`,
        vaultMeta: `${ns}_local_vault_meta_v1`,
        gasUrl: `${ns}_gas_webapp_url_v1`,
        gasAutoSync: `${ns}_gas_auto_sync_v1`,
        gasSyncHold: `${ns}_gas_sync_hold_v1`,
        lastSeenResetAt: `${ns}_last_seen_reset_at_v1`,
        lastSeenRestoredAt: `${ns}_last_seen_restored_at_v1`,
        offlinePending: `${ns}_offline_pending_sync_v1`,
        settingsUpdatedAt: `${ns}_settings_updated_at_v1`,
        settingsDirty: `${ns}_settings_dirty_v1`,
        uploadPrivatePref: `${ns}_upload_private_pref_v1`,
        currentOperator: `${ns}_current_operator_v1`,
        ledgerOpen: `${ns}_ledger_zone_expanded_v1`,
        settlementOpen: `${ns}_settlement_zone_expanded_v1`,
        dataSuiteOpen: `${ns}_data_suite_expanded_v1`
    };
}

function sanitizeTripConfig(rawCfg) {
    const base = JSON.parse(JSON.stringify(DEFAULT_TRIP_CONFIG));
    const src = (rawCfg && typeof rawCfg === 'object') ? rawCfg : {};
    const cleanTripId = sanitizeTripId(src.tripId, base.tripId);
    const rawMembers = Array.isArray(src.members) ? Array.from(new Set(src.members.map(m => String(m).trim()).filter(Boolean))) : [];
    const members = rawMembers.length > 0 ? rawMembers : [...base.members];
    const splitMode = ['all', 'custom', 'payer'].includes(src.defaultSplitMode) ? src.defaultSplitMode : 'all';
    let customSplit = Array.isArray(src.defaultSplitMembers) ? members.filter(m => src.defaultSplitMembers.includes(m)) : [...members];
    if (customSplit.length === 0) customSplit = [...members];

    const memberShares = {};
    members.forEach(m => {
        const val = Number(src.memberShares && src.memberShares[m]);
        memberShares[m] = (Number.isFinite(val) && val > 0) ? Number(val.toFixed(2)) : 1;
    });

    const todayParts = getSystemTodayParts();
    const days = (Array.isArray(src.days) && src.days.length > 0)
        ? src.days.map((d, idx) => {
            const fallbackParts = addCalendarDays(todayParts, idx);
            const parsed = parseCalendarYMD(d && d.fullDate) || fallbackParts;
            return {
                dayLabel: String((d && d.dayLabel) || `Day ${idx + 1}`).trim() || `Day ${idx + 1}`,
                date: String((d && d.date) || '').trim() || formatShortDateDDMM(parsed),
                fullDate: formatFullDateSlash(parsed)
            };
        })
        : buildDefaultTodayDayList();

    const categories = (Array.isArray(src.categories) && src.categories.length > 0)
        ? Array.from(new Set(src.categories.map(c => String(c).trim()).filter(Boolean)))
        : [...base.categories];

    const baseCurrency = String(src.baseCurrency || 'HKD').trim().toUpperCase() || 'HKD';
    const foreignCurrency = src.foreignCurrency !== undefined ? String(src.foreignCurrency || '').trim().toUpperCase() : base.foreignCurrency;

    return {
        tripId: cleanTripId,
        tripTitle: String(src.tripTitle || base.tripTitle).trim() || '旅行開支紀錄',
        tripSubtitle: src.tripSubtitle !== undefined ? String(src.tripSubtitle).trim() : '',
        periodLabel: src.periodLabel !== undefined ? String(src.periodLabel).trim() : base.periodLabel,
        baseCurrency,
        baseCurrencySymbol: src.baseCurrencySymbol !== undefined ? String(src.baseCurrencySymbol) : '$',
        foreignCurrency: foreignCurrency === baseCurrency ? '' : foreignCurrency,
        foreignCurrencySymbol: src.foreignCurrencySymbol !== undefined ? String(src.foreignCurrencySymbol) : '',
        defaultRate100ToBase: Number(src.defaultRate100ToBase) > 0 ? Number(src.defaultRate100ToBase) : 1.00,
        members, memberShares, defaultSplitMode: splitMode, defaultSplitMembers: customSplit,
        defaultPayer: members.includes(src.defaultPayer) ? src.defaultPayer : members[0],
        days, categories: categories.length > 0 ? categories : ['交通', '門票', '用餐', '其他'],
        resetPasscode: String(src.resetPasscode || '0000').trim() || '0000',
        exportFilePrefix: String(src.exportFilePrefix || cleanTripId).trim(),
        defaultGasWebAppUrl: String(src.defaultGasWebAppUrl || base.defaultGasWebAppUrl).trim()
    };
}

const getTripsRegistry = () => {
    try {
        const parsed = JSON.parse(localStorage.getItem(GLOBAL_TRIPS_REGISTRY_KEY) || '{}');
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch { return {}; }
};

function saveTripToRegistry(cfg) {
    const clean = sanitizeTripConfig(cfg);
    const reg = getTripsRegistry();
    reg[clean.tripId] = clean;
    try {
        localStorage.setItem(GLOBAL_TRIPS_REGISTRY_KEY, JSON.stringify(reg));
        localStorage.setItem(GLOBAL_ACTIVE_TRIP_ID_KEY, clean.tripId);
    } catch {}
    return clean;
}

/* =====================================================================
 * 模組 2：行程設定雲端同步 (TripSettingsCloudSync)
 * ===================================================================== */
const TripSettingsCloudSync = (() => {
    const toMs = ts => (!ts ? 0 : (typeof ts === 'number' ? ts : (Number(ts) || Date.parse(String(ts)) || 0)));
    const buildPayload = (cfg = TRIP_CONFIG) => {
        const c = sanitizeTripConfig(cfg);
        return {
            tripId: c.tripId, tripTitle: c.tripTitle, tripSubtitle: c.tripSubtitle, periodLabel: c.periodLabel,
            baseCurrency: c.baseCurrency, baseCurrencySymbol: c.baseCurrencySymbol,
            foreignCurrency: c.foreignCurrency, foreignCurrencySymbol: c.foreignCurrencySymbol,
            defaultRate100ToBase: c.defaultRate100ToBase, members: [...c.members],
            memberShares: { ...c.memberShares }, defaultSplitMode: c.defaultSplitMode,
            defaultSplitMembers: [...c.defaultSplitMembers], defaultPayer: c.defaultPayer,
            days: c.days.map(d => ({ ...d })), categories: [...c.categories],
            resetPasscode: c.resetPasscode, exportFilePrefix: c.exportFilePrefix
        };
    };

    function readLocalMeta(tripId = TRIP_CONFIG.tripId) {
        const keys = buildStorageKeysForTrip(tripId);
        const reg = getTripsRegistry();
        const cfg = reg[tripId] ? sanitizeTripConfig(reg[tripId]) : sanitizeTripConfig(TRIP_CONFIG);
        return {
            settings: buildPayload(cfg),
            updatedAt: localStorage.getItem(keys.settingsUpdatedAt) || '',
            isDirty: localStorage.getItem(keys.settingsDirty) === '1'
        };
    }

    function markLocalSaved(cfg = TRIP_CONFIG, iso = new Date().toISOString()) {
        const clean = sanitizeTripConfig(cfg);
        const keys = buildStorageKeysForTrip(clean.tripId);
        try { localStorage.setItem(keys.settingsUpdatedAt, iso); localStorage.setItem(keys.settingsDirty, '1'); } catch {}
        return { tripId: clean.tripId, settings: buildPayload(clean), settingsUpdatedAt: iso };
    }

    function markCloudSynced(tripId = TRIP_CONFIG.tripId, iso = '') {
        const keys = buildStorageKeysForTrip(tripId);
        try {
            localStorage.setItem(keys.settingsDirty, '0');
            if (iso) localStorage.setItem(keys.settingsUpdatedAt, String(iso));
        } catch {}
    }

    async function pushSettingsToCloud(gasUrl = getGasSyncUrl(), extra = {}) {
        const tripId = TRIP_CONFIG.tripId;
        const local = readLocalMeta(tripId);
        if (!gasUrl || !local.settings) return { ok: false, skipped: true };
        const nowIso = local.updatedAt || new Date().toISOString();
        const res = await fetch(gasUrl, {
            method: 'POST', keepalive: true, headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'syncSettings', ...extra, tripId, tripTitle: local.settings.tripTitle, settings: local.settings, settingsUpdatedAt: nowIso, updatedAt: extra.updatedAt || nowIso })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data && data.ok !== false) markCloudSynced(tripId, data.settingsUpdatedAt || nowIso);
        return data;
    }

    function applyCloudSettingsResponse(data, forceReplace = false) {
        if (!data || typeof data !== 'object' || !data.settings || typeof data.settings !== 'object') return false;
        const cs = data.settings;
        if (!Object.keys(cs).length) return false;
        const tripId = TRIP_CONFIG.tripId;
        const local = readLocalMeta(tripId);
        const cloudUpdatedAt = String(data.settingsUpdatedAt || '').trim();
        const cloudMs = toMs(cloudUpdatedAt), localMs = toMs(local.updatedAt);

        if (forceReplace || (!local.isDirty && (cloudMs >= localMs || localMs === 0)) || (local.isDirty && cloudMs > localMs)) {
            const mergedCfg = sanitizeTripConfig({ ...TRIP_CONFIG, ...cs, tripId, defaultGasWebAppUrl: TRIP_CONFIG.defaultGasWebAppUrl });
            const changed = JSON.stringify(buildPayload(TRIP_CONFIG)) !== JSON.stringify(buildPayload(mergedCfg));
            saveTripToRegistry(mergedCfg);
            refreshDerivedConfigGlobals(mergedCfg);
            markCloudSynced(tripId, cloudUpdatedAt || local.updatedAt || new Date().toISOString());
            if (changed) {
                initDynamicConfigUI();
                if (document.getElementById('tab-settings')?.classList.contains('active')) populateSettingsFormFromConfig();
                return true;
            }
        }
        return false;
    }

    return { buildSyncableSettingsPayload: buildPayload, readLocalSettingsMeta: readLocalMeta, markLocalSettingsSaved: markLocalSaved, markCloudSynced, pushSettingsToCloud, applyCloudSettingsResponse };
})();

/* =====================================================================
 * 模組 3：全域狀態初始化與格式化工具
 * ===================================================================== */
function buildHostOverridePatch(rawObj, baseCfg) {
    if (!rawObj || typeof rawObj !== 'object') return {};
    const patch = {};
    const title = String(rawObj.title || rawObj.tripTitle || '').trim();
    if (title) patch.tripTitle = title;
    if (rawObj.subtitle !== undefined || rawObj.tripSubtitle !== undefined) {
        patch.tripSubtitle = String(rawObj.subtitle ?? rawObj.tripSubtitle ?? '').trim();
    }
    if (rawObj.periodLabel !== undefined) {
        patch.periodLabel = String(rawObj.periodLabel || '').trim();
    }
    const baseCur = String(rawObj.baseCur || rawObj.baseCurrency || '').trim().toUpperCase();
    if (baseCur) patch.baseCurrency = baseCur;
    const foreignCur = rawObj.cur !== undefined ? rawObj.cur : rawObj.foreignCurrency;
    if (foreignCur !== undefined) {
        patch.foreignCurrency = String(foreignCur || '').trim().toUpperCase();
    }
    const rateNum = Number(rawObj.rate ?? rawObj.defaultRate100ToBase);
    if (Number.isFinite(rateNum) && rateNum > 0) {
        patch.defaultRate100ToBase = rateNum;
    }
    const gasUrl = String(rawObj.gasUrl || rawObj.scriptUrl || rawObj.defaultGasWebAppUrl || '').trim();
    if (gasUrl) patch.defaultGasWebAppUrl = gasUrl;

    const rawMembers = rawObj.members;
    let parsedMembers = [];
    if (Array.isArray(rawMembers)) {
        parsedMembers = rawMembers.map(m => String(m || '').trim()).filter(Boolean);
    } else if (typeof rawMembers === 'string' && rawMembers.trim()) {
        parsedMembers = rawMembers.split(/[,，、]+/).map(m => m.trim()).filter(Boolean);
    }
    if (parsedMembers.length > 0) {
        const uniqueMembers = Array.from(new Set(parsedMembers));
        patch.members = uniqueMembers;
        const prevShares = (baseCfg && baseCfg.memberShares) || {};
        const nextShares = {};
        uniqueMembers.forEach(m => { nextShares[m] = Number(prevShares[m]) > 0 ? Number(prevShares[m]) : 1; });
        patch.memberShares = nextShares;
        if (!uniqueMembers.includes(baseCfg?.defaultPayer)) {
            patch.defaultPayer = uniqueMembers[0];
        }
        if ((baseCfg?.defaultSplitMode || 'all') === 'all') {
            patch.defaultSplitMembers = [...uniqueMembers];
        }
    }

    const daysCount = parseInt(rawObj.days, 10);
    const startParts = parseCalendarYMD(rawObj.start || rawObj.startDate);
    if ((Number.isFinite(daysCount) && daysCount > 0) || startParts) {
        const count = (Number.isFinite(daysCount) && daysCount > 0)
            ? Math.min(daysCount, 60)
            : (Array.isArray(baseCfg?.days) && baseCfg.days.length ? baseCfg.days.length : 1);
        const anchor = startParts || parseCalendarYMD(baseCfg?.days?.[0]?.fullDate) || getSystemTodayParts();
        const generatedDays = [];
        for (let i = 0; i < count; i++) {
            const p = addCalendarDays(anchor, i);
            generatedDays.push({
                dayLabel: `Day ${i + 1}`,
                date: formatShortDateDDMM(p),
                fullDate: formatFullDateSlash(p)
            });
        }
        patch.days = generatedDays;
        if (!patch.periodLabel && generatedDays.length > 0) {
            const firstIso = generatedDays[0].fullDate.replace(/\//g, '-');
            const lastIso = generatedDays[generatedDays.length - 1].fullDate.replace(/\//g, '-');
            patch.periodLabel = generatedDays.length > 1 ? `${firstIso} to ${lastIso}` : firstIso;
        }
    }
    return patch;
}

function loadInitialTripConfig() {
    const params = new URLSearchParams(window.location.search);
    let encoded = params.get('cfg');
    if (!encoded && window.location.hash.includes('cfg=')) {
        encoded = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('cfg');
    }
    if (encoded) {
        try {
            const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
            const saved = saveTripToRegistry(JSON.parse(new TextDecoder().decode(bytes)));
            params.delete('cfg');
            window.history.replaceState({}, document.title, window.location.pathname + (params.toString() ? `?${params}` : ''));
            return saved;
        } catch {}
    }
    const reg = getTripsRegistry();
    const qTrip = sanitizeTripId(params.get('tripId') || params.get('trip'), '');
    const activeId = qTrip || localStorage.getItem(GLOBAL_ACTIVE_TRIP_ID_KEY) || DEFAULT_TRIP_CONFIG.tripId;
    const existingCfg = reg[activeId] ? sanitizeTripConfig(reg[activeId]) : { ...DEFAULT_TRIP_CONFIG, tripId: activeId };

    const queryObj = Object.fromEntries(params.entries());
    const hostPatch = buildHostOverridePatch(queryObj, existingCfg);
    if (Object.keys(hostPatch).length > 0) {
        return saveTripToRegistry({ ...existingCfg, ...hostPatch, tripId: activeId });
    }
    return reg[activeId] ? existingCfg : saveTripToRegistry(existingCfg);
}

let TRIP_CONFIG = loadInitialTripConfig();
let STORAGE_NS = TRIP_CONFIG.tripId;
let SK = buildStorageKeysForTrip(STORAGE_NS);
let BASE_CURR, BASE_SYM, FOREIGN_CURR, HAS_FOREIGN_CURR, FOREIGN_SYM, DEFAULT_RATE, ALL_MEMBERS, MEMBER_SHARES, dayMetaList, DEFAULT_CATEGORIES, RESET_PASSCODE;
let formSplitMembers = [], overviewMode = 'all', overviewMember = '', emergencyRescueExpanded = false;

function computeDefaultFormSplitMembers() {
    const mode = TRIP_CONFIG.defaultSplitMode || 'all';
    if (mode === 'payer') {
        const p = document.getElementById('expPayer')?.value || TRIP_CONFIG.defaultPayer;
        return [ALL_MEMBERS.includes(p) ? p : ALL_MEMBERS[0]];
    }
    if (mode === 'custom') {
        const valid = ALL_MEMBERS.filter(m => (TRIP_CONFIG.defaultSplitMembers || []).includes(m));
        return valid.length > 0 ? valid : [...ALL_MEMBERS];
    }
    return [...ALL_MEMBERS];
}

function refreshDerivedConfigGlobals(cfg) {
    TRIP_CONFIG = sanitizeTripConfig(cfg);
    STORAGE_NS = TRIP_CONFIG.tripId;
    SK = buildStorageKeysForTrip(STORAGE_NS);
    BASE_CURR = TRIP_CONFIG.baseCurrency;
    BASE_SYM = TRIP_CONFIG.baseCurrencySymbol;
    FOREIGN_CURR = TRIP_CONFIG.foreignCurrency;
    HAS_FOREIGN_CURR = Boolean(FOREIGN_CURR && FOREIGN_CURR !== BASE_CURR);
    FOREIGN_SYM = TRIP_CONFIG.foreignCurrencySymbol;
    DEFAULT_RATE = TRIP_CONFIG.defaultRate100ToBase;
    ALL_MEMBERS = [...TRIP_CONFIG.members];
    MEMBER_SHARES = { ...TRIP_CONFIG.memberShares };
    dayMetaList = TRIP_CONFIG.days.map((d, i) => ({
        dayLabel: d.dayLabel || `Day ${i + 1}`, date: d.date || '', fullDate: d.fullDate || '', dateVal: `${d.fullDate}|${d.dayLabel}`
    }));
    DEFAULT_CATEGORIES = [...TRIP_CONFIG.categories];
    RESET_PASSCODE = TRIP_CONFIG.resetPasscode;
    formSplitMembers = computeDefaultFormSplitMembers();
}
refreshDerivedConfigGlobals(TRIP_CONFIG);

const getMemberAvatarClass = name => `avatar-palette-${Math.max(0, ALL_MEMBERS.indexOf(name)) % 8}`;
const formatBaseAmount = (val, dec = 2) => `${BASE_CURR} ${BASE_SYM}${Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
const formatBaseShort = val => `${BASE_SYM}${Math.round(Number(val || 0)).toLocaleString('en-US')}`;
const formatBaseDayTotal = val => {
    const num = Math.round(Number(val || 0)).toLocaleString('en-US');
    const prefix = BASE_CURR === 'HKD' ? 'HK$' : (BASE_CURR === 'USD' ? 'US$' : (BASE_CURR === 'TWD' ? 'NT$' : `${BASE_CURR}${BASE_SYM}`));
    return `${prefix}${num}`;
};
const formatForeignAmount = val => {
    const num = Number(val || 0), dec = Math.abs(num % 1) > 0.001 ? 2 : 0;
    return `${FOREIGN_SYM || FOREIGN_CURR + ' '}${num.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
};
const CURRENCY_SYMBOL_FALLBACK = {
    HKD: '$', USD: 'USD$', TWD: 'NT$', JPY: '¥',
    CNY: '¥', EUR: '€', GBP: '£', KRW: '₩', THB: '฿', SGD: 'S$'
};

function getCurrencyDisplayPrefix(curr) {
    const code = String(curr || '').trim().toUpperCase();
    if (!code || code === BASE_CURR) return BASE_SYM || `${BASE_CURR} `;
    if (HAS_FOREIGN_CURR && code === FOREIGN_CURR) {
        return FOREIGN_SYM || `${FOREIGN_CURR} `;
    }
    const sym = CURRENCY_SYMBOL_FALLBACK[code];
    return sym ? `${code} ${sym}` : `${code} `;
}

const formatItemCurrencyAmount = (curr, amt) => {
    const code = String(curr || BASE_CURR).trim().toUpperCase();
    const num = Number(amt || 0);
    if (code === BASE_CURR) return formatBaseAmount(num, 2);
    if (HAS_FOREIGN_CURR && code === FOREIGN_CURR) return formatForeignAmount(num);
    const dec = Math.abs(num % 1) > 0.001 ? 2 : 0;
    const formattedNum = num.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    return `${getCurrencyDisplayPrefix(code)}${formattedNum}`;
};

function getEffectiveItemRate100(itemOrCurr, activeRate100) {
    const isObj = itemOrCurr && typeof itemOrCurr === 'object';
    const code = String(isObj ? (itemOrCurr.currency || BASE_CURR) : (itemOrCurr || BASE_CURR)).trim().toUpperCase();
    if (code === BASE_CURR) return 100;
    if (HAS_FOREIGN_CURR && code === FOREIGN_CURR) {
        return Number(activeRate100) > 0 ? Number(activeRate100) : DEFAULT_RATE;
    }
    const frozen = isObj ? Number(itemOrCurr.rate100ToBase) : NaN;
    return (Number.isFinite(frozen) && frozen > 0) ? frozen : null;
}

function convertItemToBase(itemOrCurr, amtOrRate, maybeRate100) {
    const isObj = itemOrCurr && typeof itemOrCurr === 'object';
    const code = String(isObj ? (itemOrCurr.currency || BASE_CURR) : (itemOrCurr || BASE_CURR)).trim().toUpperCase();
    const amt = isObj ? Number(itemOrCurr.amount || 0) : Number(amtOrRate || 0);
    const activeRate = isObj ? amtOrRate : maybeRate100;
    if (code === BASE_CURR) return amt;
    const effRate = getEffectiveItemRate100(itemOrCurr, activeRate);
    return (effRate !== null && effRate > 0) ? amt * (effRate / 100) : 0;
}
const convertToBase = (curr, amt, rate100) => convertItemToBase(curr, amt, rate100);
const getMemberDefaultShare = m => (Number(MEMBER_SHARES[m]) > 0 ? Number(MEMBER_SHARES[m]) : 1);
const formatShareNumber = v => Number.isInteger(Number(v)) ? String(v) : String(Number(Number(v).toFixed(2)));

function normalizeSplitWith(item) {
    if (Array.isArray(item.splitWith)) {
        const cleaned = Array.from(new Set(item.splitWith.map(m => String(m || '').trim()).filter(Boolean)));
        if (cleaned.length > 0) return [...ALL_MEMBERS.filter(m => cleaned.includes(m)), ...cleaned.filter(m => !ALL_MEMBERS.includes(m))];
    }
    const payer = String(item.payer || '').trim() || ALL_MEMBERS[0];
    return item.expType === 'personal' ? [payer] : [...ALL_MEMBERS];
}

function getItemMemberShares(item) {
    const splitList = normalizeSplitWith(item), saved = item?.splitShares || {}, res = {};
    splitList.forEach(m => { res[m] = Number(saved[m]) > 0 ? Number(saved[m]) : getMemberDefaultShare(m); });
    return res;
}

const getTotalSharesForList = (list, map = null) => list.reduce((s, m) => s + (map && Number(map[m]) > 0 ? Number(map[m]) : getMemberDefaultShare(m)), 0);

function formatSplitSummary(splitList, shareMap = null) {
    const shares = {};
    splitList.forEach(m => { shares[m] = (shareMap && Number(shareMap[m]) > 0) ? Number(shareMap[m]) : getMemberDefaultShare(m); });
    const total = getTotalSharesForList(splitList, shares);
    if (splitList.some(m => shares[m] !== 1)) return `除${formatShareNumber(total)}份(${splitList.map(m => `${m}×${formatShareNumber(shares[m])}`).join(', ')})`;
    if (splitList.length === ALL_MEMBERS.length && ALL_MEMBERS.length > 1) return `${ALL_MEMBERS.length}人分`;
    return splitList.length === 1 ? `個人(${splitList[0]})` : `${splitList.length}人分(${splitList.join(', ')})`;
}

function getCurrentOperatorName(fallbackPayer = '') {
    const saved = String(localStorage.getItem(SK.currentOperator) || '').trim();
    if (saved && ALL_MEMBERS.includes(saved)) return saved;
    const uiVal = String(document.getElementById('currentOperatorSelect')?.value || '').trim();
    if (uiVal && ALL_MEMBERS.includes(uiVal)) return uiVal;
    const payer = String(fallbackPayer || document.getElementById('expPayer')?.value || '').trim();
    if (payer) return payer;
    return TRIP_CONFIG.defaultPayer || ALL_MEMBERS[0] || '本機使用者';
}

function setCurrentOperatorName(name) {
    const clean = String(name || '').trim();
    if (!clean) return;
    localStorage.setItem(SK.currentOperator, clean);
    const sel = document.getElementById('currentOperatorSelect');
    if (sel && sel.value !== clean) sel.value = clean;
    if (ALL_MEMBERS.includes(clean)) {
        const payerSel = document.getElementById('expPayer');
        if (payerSel && payerSel.value !== clean) {
            payerSel.value = clean;
            onFormPayerChange(clean);
        }
        overviewMember = clean;
        const ovSel = document.getElementById('overviewMemberSelect');
        if (ovSel && ovSel.value !== clean) ovSel.value = clean;
    }
    updateCalculations(false);
    showCopyToast(`<i class="fas fa-user-check text-primary me-1"></i> 目前操作者已設為：<b>${escapeHtmlAttr(clean)}</b>（付款人與個人檢視已同步）`, 2000);
}

function buildExpenseSnapshotSummary(item) {
    if (!item || typeof item !== 'object') return null;
    const splitWith = normalizeSplitWith(item);
    const shareMap = getItemMemberShares(item);
    return {
        dayLabel: String(item.dayLabel || ''),
        name: String(item.name || ''),
        payer: String(item.payer || ''),
        category: String(item.category || ''),
        currency: String(item.currency || BASE_CURR),
        amount: Number(item.amount || 0),
        splitSummary: formatSplitSummary(splitWith, shareMap)
    };
}

function formatExpenseDiffSummary(prevItem, nextItem) {
    const before = buildExpenseSnapshotSummary(prevItem);
    const after = buildExpenseSnapshotSummary(nextItem);
    if (!before || !after) return '';
    const diffs = [];
    if (before.name !== after.name) diffs.push(`名稱「${before.name}」➔「${after.name}」`);
    if (before.currency !== after.currency || before.amount !== after.amount) {
        diffs.push(`金額 ${formatItemCurrencyAmount(before.currency, before.amount)} ➔ ${formatItemCurrencyAmount(after.currency, after.amount)}`);
    }
    if (before.payer !== after.payer) diffs.push(`付款人 ${before.payer} ➔ ${after.payer}`);
    if (before.dayLabel !== after.dayLabel) diffs.push(`日期 ${before.dayLabel} ➔ ${after.dayLabel}`);
    if (before.category !== after.category) diffs.push(`類別 ${before.category} ➔ ${after.category}`);
    if (before.splitSummary !== after.splitSummary) diffs.push(`分攤 ${before.splitSummary} ➔ ${after.splitSummary}`);
    return diffs.join('；');
}

// 統一判斷是否為「付款人 === 唯一分攤人」的純私人項目（取代重複的 isSelfPaidSoloExpense）
function isPurePrivateExpense(item) {
    if (!item || typeof item !== 'object') return false;
    const splitList = normalizeSplitWith(item);
    const payer = String(item.payer || '').trim();
    return splitList.length === 1 && payer !== '' && String(splitList[0] || '').trim() === payer;
}

function isSoloPersonalExpense(item) {
    if (!item || typeof item !== 'object') return false;
    return normalizeSplitWith(item).length === 1;
}

function resolveExpenseType(item) {
    return isSoloPersonalExpense(item) ? 'personal' : 'group';
}

