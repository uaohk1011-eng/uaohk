/* =====================================================================
 * 模組 5：帳本資料讀寫、墓碑機制與雲端同步
 * ===================================================================== */
let isApplyingCloudData = false, cloudSyncQueue = Promise.resolve(), pendingSyncDebounceTimer = null;
let pendingSyncBatch = { silent: true, mergeBeforePush: true, forceOverwrite: false, clearResetAt: false, resetAt: '', restoredAt: '', touchedIds: new Set() };
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const getExpenses = () => { try { const a = JSON.parse(localStorage.getItem(SK.expenses) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
let customGasUrlOverride = '';
const getGasSyncUrl = () => (customGasUrlOverride || TRIP_CONFIG.defaultGasWebAppUrl || '').trim();
const getBoolFlag = (key, def = false) => { const v = localStorage.getItem(key); return v === null ? def : v === 'true'; };
const setBoolFlag = (key, flag) => flag ? localStorage.setItem(key, 'true') : localStorage.removeItem(key);
const isCloudAutoSyncEnabled = () => getBoolFlag(SK.gasAutoSync, true);
const isSyncHeldUntilAction = () => getBoolFlag(SK.gasSyncHold);
const isLocalClearedState = () => getBoolFlag(SK.localCleared);
const isRestoredGuardState = () => getBoolFlag(SK.restoredGuard);
const isImportedHoldState = () => getBoolFlag(SK.importedGuard);
const isBrowserOffline = () => navigator.onLine === false;

function setSyncHeldUntilAction(flag) {
    setBoolFlag(SK.gasSyncHold, flag);
    syncAutoSyncControlsUI();
    syncPrivatePrefToggleUI();
}
const setLocalClearedState = flag => setBoolFlag(SK.localCleared, flag);
const setRestoredGuardState = flag => setBoolFlag(SK.restoredGuard, flag);
const setImportedHoldState = flag => setBoolFlag(SK.importedGuard, flag);
function getArmedHoldBadgeText() {
    if (isImportedHoldState()) return '待觸發（已匯入還原）';
    if (isRestoredGuardState()) return '待觸發（已回復備份）';
    if (isLocalClearedState()) return '待觸發（已清空）';
    return '待觸發（有異動才同步）';
}
const isProtectedHoldRequired = () => isLocalClearedState() || isRestoredGuardState() || isImportedHoldState();

function clearAllGuardFlags() {
    setSyncHeldUntilAction(false);
    setLocalClearedState(false);
    setRestoredGuardState(false);
    setImportedHoldState(false);
}

function getTombstoneMap() {
    const map = new Map(), now = Date.now();
    try {
        const arr = JSON.parse(localStorage.getItem(SK.tombstones) || '[]');
        if (Array.isArray(arr)) arr.forEach(e => {
            const id = String(e?.id || '').trim(), ts = e?.deletedAtTs || parseIsoTs(e?.deletedAt);
            if (id && !isNaN(ts) && (now - ts <= TOMBSTONE_TTL_MS)) map.set(id, { id, deletedAt: e.deletedAt || new Date(ts).toISOString(), deletedAtTs: ts });
        });
    } catch {}
    return map;
}
const persistTombstoneMap = map => localStorage.setItem(SK.tombstones, JSON.stringify(Array.from(map.values())));
const markExpensesDeleted = (ids, iso = new Date().toISOString()) => {
    const map = getTombstoneMap(), ts = parseIsoTs(iso) || Date.now();
    ids.forEach(id => {
        const sid = String(id || '').trim();
        if (sid) map.set(sid, { id: sid, deletedAt: iso, deletedAtTs: ts });
    });
    persistTombstoneMap(map);
};
const unmarkExpensesDeleted = ids => {
    const map = getTombstoneMap();
    ids.forEach(id => map.delete(String(id || '').trim()));
    persistTombstoneMap(map);
};

const getLastSeenResetAt = () => String(localStorage.getItem(SK.lastSeenResetAt) || '').trim();
const setLastSeenResetAt = iso => {
    const val = String(iso || '').trim();
    if (val) localStorage.setItem(SK.lastSeenResetAt, val);
};
const isCloudResetNewerThanSeen = cloudResetAt => {
    const cloudStr = String(cloudResetAt || '').trim();
    const cloudMs = parseIsoTs(cloudStr);
    if (!cloudStr || isNaN(cloudMs) || cloudMs <= 0) return false;
    const seenMs = parseIsoTs(getLastSeenResetAt());
    return isNaN(seenMs) || seenMs <= 0 || cloudMs > seenMs;
};

const getLastSeenRestoredAt = () => String(localStorage.getItem(SK.lastSeenRestoredAt) || '').trim();
const setLastSeenRestoredAt = iso => {
    const val = String(iso || '').trim();
    if (val) localStorage.setItem(SK.lastSeenRestoredAt, val);
};
const isCloudRestoredNewerThanSeen = cloudRestoredAt => {
    const cloudStr = String(cloudRestoredAt || '').trim();
    const cloudMs = parseIsoTs(cloudStr);
    if (!cloudStr || isNaN(cloudMs) || cloudMs <= 0) return false;
    const seenMs = parseIsoTs(getLastSeenRestoredAt());
    return isNaN(seenMs) || seenMs <= 0 || cloudMs > seenMs;
};

let activeCloudConflictPromptType = '';
function promptCloudConflictDecision(kind, { cloudStamp, cloudExpenses, rate100, settingsData }) {
    const stampStr = String(cloudStamp || '').trim();
    if (!stampStr || activeCloudConflictPromptType) return;
    activeCloudConflictPromptType = kind;
    const isReset = kind === 'reset';
    const allLocal = getExpenses();
    const localPrivateKeep = allLocal.filter(x => isLocalOnlyPrivateExpense(x));
    const cloudCount = Array.isArray(cloudExpenses) ? cloudExpenses.length : 0;
    const localCount = allLocal.length;

    const titleHtml = isReset
        ? `<i class="fas fa-exclamation-triangle text-warning me-2"></i>偵測到雲端已重置／清空`
        : `<i class="fas fa-exclamation-triangle text-warning me-2"></i>偵測到雲端已被整批復原／覆蓋`;
    const statusText = isReset
        ? (cloudCount === 0 ? '雲端資料目前已被其他裝置清空（0 筆紀錄）' : `雲端已執行重置並更新為 ${cloudCount} 筆紀錄`)
        : `雲端帳本剛剛被其他裝置執行「整批覆蓋／還原」（目前雲端 <b>${cloudCount}</b> 筆）`;
    const privateKeepNote = localPrivateKeep.length > 0
        ? `<br><span class="text-success-emphasis"><i class="fas fa-lock me-1"></i>偵測到 <b>${localPrivateKeep.length}</b> 筆「${isReset ? '僅本機個人帳' : '限本機／個人帳'}」，${isReset ? '跟隨雲端' : '覆蓋'}時將會完整保留，不會被${isReset ? '清空' : '蓋掉'}。</span>`
        : '';
    const calloutMsg = isReset
        ? '為避免舊資料意外覆蓋雲端，系統已暫時停止自動上傳，請選擇處理方式：'
        : '為避免本機舊墓碑或舊資料與雲端產生出入，系統已暫停自動上傳，請選擇處理方式：';

    const applyCloudAlignment = () => {
        activeCloudConflictPromptType = '';
        const cleanCloud = Array.isArray(cloudExpenses) ? cloudExpenses : [];
        const latestLocalAll = getExpenses();
        const preservedPrivates = latestLocalAll.filter(x => isLocalOnlyPrivateExpense(x));
        const cloudIdSet = new Set(cleanCloud.map(x => String(x.id)));
        const mergedNext = [...preservedPrivates.filter(x => !cloudIdSet.has(String(x.id))), ...cleanCloud];
        if (!isReset && latestLocalAll.length > 0) captureFullLedgerToLocalVault();

        isApplyingCloudData = true;
        try {
            localStorage.setItem(SK.expenses, JSON.stringify(mergedNext));
            localStorage.removeItem(SK.pendingEdited);
            localStorage.removeItem(SK.pendingCloudDelete);
            localStorage.removeItem(SK.tombstones);
            clearOfflinePendingState();
            if (isReset) {
                setLocalClearedState(false);
                setSyncHeldUntilAction(false);
                setLastSeenResetAt(stampStr);
            } else {
                clearAllGuardFlags();
                setLastSeenRestoredAt(stampStr);
            }
            if (settingsData) TripSettingsCloudSync.applyCloudSettingsResponse(settingsData, true);
            if (HAS_FOREIGN_CURR && Number(rate100) > 0) {
                const fmt = Number(rate100).toFixed(2);
                const rInp = document.getElementById('rateForeign100');
                if (rInp) rInp.value = fmt;
                localStorage.setItem(SK.rate, fmt);
            }
            updateCalculations(false);
            if (!isReset) { renderLocalVaultUI(); syncDataSuiteHeaderSummary(); }
        } finally {
            isApplyingCloudData = false;
        }
        updateCloudSyncBadge('已同步', 'success');
        const keptMsg = preservedPrivates.length > 0 ? `（已保留 ${preservedPrivates.length} 筆${isReset ? '本機個人帳' : '限本機資料'}）` : '';
        showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> ${isReset ? '已跟隨雲端最新狀態' : '已由雲端覆蓋對齊'}（共 ${mergedNext.length} 筆）${keptMsg}`);
    };

    const pauseAndKeepLocal = () => {
        activeCloudConflictPromptType = '';
        setSyncHeldUntilAction(false);
        localStorage.setItem(SK.gasAutoSync, 'false');
        renderSyncIndicators('自動同步已關閉', 'stopped');
        showCopyToast(`<i class="fas fa-pause-circle text-warning me-1"></i> 已${isReset ? '暫停' : '停止自動'}同步並保留本機${isReset ? '紀錄' : '資料'}`);
    };

    showActionConfirmModal({
        titleHtml,
        descHtml: `${statusText}，而這台裝置目前仍有 <b>${localCount}</b> 筆本機紀錄。${privateKeepNote}<div class="app-callout is-warning is-compact mt-2"><span class="app-callout-icon"><i class="fas fa-shield-alt"></i></span><div class="app-callout-body">${calloutMsg}</div></div>`,
        buttons: [
            {
                variant: 'danger',
                label: isReset ? '<i class="fas fa-sync-alt me-1"></i> 繼續同步（跟隨雲端最新狀態）' : '<i class="fas fa-cloud-download-alt me-1"></i> 被雲覆蓋本機資料（不含限本機）',
                sublabel: isReset
                    ? (localPrivateKeep.length > 0 ? `清空公帳並對齊雲端最新狀態，同時保留本機 ${localPrivateKeep.length} 筆個人帳。` : '將會清空這台裝置目前的本機紀錄，並對齊雲端最新狀態。')
                    : (localPrivateKeep.length > 0 ? `以雲端最新 ${cloudCount} 筆覆蓋本機公帳並解除舊刪除阻擋，同時保留本機 ${localPrivateKeep.length} 筆限本機／個人帳。` : `以雲端最新 ${cloudCount} 筆完整覆蓋本機帳本，並解除舊刪除阻擋以對齊雲端。`),
                onClick: applyCloudAlignment
            },
            {
                variant: 'secondary',
                label: isReset ? '<i class="fas fa-pause-circle me-1"></i> 暫不同步（保留本機紀錄）' : '<i class="fas fa-pause-circle me-1"></i> 停止同步（保留本機資料）',
                sublabel: isReset ? '停止自動同步並保留本機現有資料，可自行備份或決定是否上傳本機資料到雲端。' : '關閉自動同步並保留這台裝置現有紀錄，避免覆蓋本機或回寫衝突資料到雲端。',
                onClick: pauseAndKeepLocal
            }
        ]
    });
    document.getElementById('actionConfirmModal')?.addEventListener('hidden.bs.modal', () => {
        if (activeCloudConflictPromptType === kind) pauseAndKeepLocal();
    }, { once: true });
}
const promptCloudResetDecision = ({ cloudResetAt, cloudExpenses, rate100, settingsData }) =>
    promptCloudConflictDecision('reset', { cloudStamp: cloudResetAt, cloudExpenses, rate100, settingsData });
const promptCloudOverwriteDecision = ({ cloudRestoredAt, cloudExpenses, rate100, settingsData }) =>
    promptCloudConflictDecision('overwrite', { cloudStamp: cloudRestoredAt, cloudExpenses, rate100, settingsData });

const isLocalOnlyPrivateExpense = item => {
    if (!item || typeof item !== 'object') return false;
    if (item.detachedFromCloud === true) return true;
    return Boolean(isPurePrivateExpense(item) && item.cloudSynced !== true && !item.cloudId);
};

function detachItemToLocalOnly(item) {
    const detached = {
        ...item,
        cloudSynced: false,
        detachedFromCloud: true
    };
    delete detached.cloudId;
    return detached;
}

function promptMissingCloudRecordDecision(item) {
    return new Promise(resolve => {
        const titleText = escapeHtmlAttr(item?.name || item?.item || item?.title || '未命名開支');
        const amountText = escapeHtmlAttr(
            item?.foreignAmount ? `${item.foreignAmount} ${FOREIGN_CURR || ''}` : `${BASE_SYM || ''}${item?.amount || 0}`
        );
        const lastEditor = escapeHtmlAttr(item?.updatedBy || item?.lastModifiedBy || '未知');
        let settled = false;
        const finish = choice => {
            if (settled) return;
            settled = true;
            resolve(choice);
        };

       showActionConfirmModal({
            titleHtml: `<i class="fas fa-exclamation-triangle text-warning me-2"></i>雲端已無此筆紀錄`,
            descHtml: `同步「<b>${titleText}</b>」（${amountText} · 最後修改：${lastEditor}）時，發現雲端已不存在此紀錄。
                <div class="app-callout is-warning is-compact mt-2 mb-0">
                    <span class="app-callout-icon"><i class="fas fa-info-circle"></i></span>
                    <div class="app-callout-body">
                        <div><b>繼續寫回雲端：</b>重新建立到雲端帳本，其他裝置會再次看到。</div>
                        <div class="mt-1"><b>改存為僅本機：</b>只留在本機，之後不再自動同步（整批覆蓋上傳除外）。</div>
                    </div>
                </div>`,
            buttons: [
                {
                    variant: 'primary',
                    label: '<i class="fas fa-cloud-upload-alt me-1"></i> 繼續寫回雲端',
                    sublabel: '重新上載至雲端共用帳本',
                    onClick: () => {
                        finish('push');
                    }
                },
                {
                    variant: 'secondary',
                    label: '<i class="fas fa-laptop me-1"></i> 改存為「僅本機」',
                    sublabel: '保留於本機，停止自動上載此筆',
                    onClick: () => {
                        finish('local');
                    }
                }
            ],
            onCancel: () => finish('cancel')
        });
    });
}

function clearAllDetachedFromCloudFlags(list) {
    if (!Array.isArray(list)) return [];
    return list.map(item => {
        if (!item || typeof item !== 'object' || !item.detachedFromCloud) return item;
        const cleaned = { ...item };
        delete cleaned.detachedFromCloud;
        return cleaned;
    });
}
const shouldUploadPrivateExpenses = () => localStorage.getItem(SK.uploadPrivatePref) === 'true';
function setUploadPrivatePref(flag) {
    localStorage.setItem(SK.uploadPrivatePref, flag ? 'true' : 'false');
    syncPrivatePrefToggleUI();
}
function syncPrivatePrefToggleUI() {
    const enabled = shouldUploadPrivateExpenses();
    const btn = document.getElementById('privateSyncToggleBtn');
    const icon = document.getElementById('privateSyncToggleIcon');
    const lbl = document.getElementById('privateSyncToggleLabel');
    if (btn) btn.classList.toggle('is-enabled', enabled);
    if (icon) icon.className = enabled ? 'fas fa-user-check' : 'fas fa-user-lock';
    if (lbl) lbl.textContent = enabled ? '個人帳同步：已開啟（將上傳個人帳）' : '個人帳同步：已關閉（僅留本機）';
}
function createTripIdSetStore(keyGetter) {
    const getSet = () => {
        try { return new Set(JSON.parse(localStorage.getItem(keyGetter()) || '[]').map(String)); } catch { return new Set(); }
    };
    const addIds = ids => {
        const s = getSet();
        ids.forEach(id => { const sid = String(id || '').trim(); if (sid) s.add(sid); });
        localStorage.setItem(keyGetter(), JSON.stringify([...s]));
    };
    const removeIds = ids => {
        const s = getSet();
        ids.forEach(id => s.delete(String(id || '').trim()));
        localStorage.setItem(keyGetter(), JSON.stringify([...s]));
    };
    return { getSet, addIds, removeIds };
}
const cloudDeleteIdStore = createTripIdSetStore(() => SK.pendingCloudDelete);
const editedIdStore = createTripIdSetStore(() => SK.pendingEdited);
const getPendingCloudDeleteIds = () => cloudDeleteIdStore.getSet();
const markPendingCloudDeleteIds = ids => cloudDeleteIdStore.addIds(ids);
const clearPendingCloudDeleteIds = ids => cloudDeleteIdStore.removeIds(ids);
const getPendingEditedIds = () => editedIdStore.getSet();
const markExpensesEdited = ids => editedIdStore.addIds(ids);
const clearPendingEditedIds = ids => editedIdStore.removeIds(ids);

function getOfflinePendingState() {
    try {
        const parsed = JSON.parse(localStorage.getItem(SK.offlinePending) || 'null');
        return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch { return null; }
}
function markOfflinePendingMutation({ touchedIds = [], hasDelete = false } = {}) {
    const cur = getOfflinePendingState() || { hasChanges: false, hasDelete: false, touchedIds: [] };
    const idSet = new Set([...(cur.touchedIds || []).map(String), ...Array.from(touchedIds || []).map(id => String(id || '').trim()).filter(Boolean)]);
    localStorage.setItem(SK.offlinePending, JSON.stringify({
        hasChanges: true,
        hasDelete: Boolean(cur.hasDelete || hasDelete),
        touchedIds: Array.from(idSet),
        updatedAt: new Date().toISOString()
    }));
}
function clearOfflinePendingState() {
    localStorage.removeItem(SK.offlinePending);
}
function hasPendingLocalMutations() {
    const st = getOfflinePendingState();
    return Boolean((st && st.hasChanges) || getPendingEditedIds().size > 0 || getPendingCloudDeleteIds().size > 0);
}

function isItemDeletedByTombstone(item, tombMap) {
    const id = String(item?.id || '').trim();
    if (!id) return false;
    const tomb = tombMap?.get(id);
    if (!tomb) return false;
    const delTs = Number(tomb.deletedAtTs || parseIsoTs(tomb.deletedAt) || 0);
    if (!delTs) return true;
    const itemTs = parseIsoTs(item?.updatedAt);
    return isNaN(itemTs) || itemTs <= delTs;
}

function mergeExpensesLists(localList, cloudList, tombMap, options = {}) {
    const allowKeepMissingCloud = Boolean(options.allowKeepMissingCloud);
    const uploadPriv = shouldUploadPrivateExpenses();
    const cloudDelSet = getPendingCloudDeleteIds();
    const lMap = new Map(localList.map(i => [String(i.id), i]));
    const cMap = new Map(cloudList.map(i => [String(i.id), i]));
    const allIds = Array.from(new Set([...lMap.keys(), ...cMap.keys()]));
    const merged = [];

    allIds.forEach(id => {
        const l = lMap.get(id), c = cMap.get(id);
        // 只要任一端已標記為雲端同步紀錄，合併後必須保留 cloudSynced 旗標，防止後續轉為個人帳被誤降級
        const eitherCloudSynced = Boolean(l?.cloudSynced || c?.cloudSynced);
        const attachCloudFlag = item => (eitherCloudSynced && item && !item.cloudSynced && !item.detachedFromCloud) ? { ...item, cloudSynced: true } : item;
        if (l && isLocalOnlyPrivateExpense(l) && !c && (!uploadPriv || l.detachedFromCloud === true)) {
            merged.push(l);
            return;
        }
        // 僅限手動合併拉取（pullMode === 'merge'）：雲端已不存在、本機還有且非本機自己刪過的墓碑
        if (allowKeepMissingCloud && l && !c) {
            if (isItemDeletedByTombstone(l, tombMap)) return;
            clearPendingEditedIds([id]);
            const detached = detachItemToLocalOnly(l);
            if (typeof options.onKeptFromCloud === 'function') options.onKeptFromCloud(detached, l);
            merged.push(detached);
            return;
        }
        if (cloudDelSet.has(id)) {
            if (l && !isItemDeletedByTombstone(l, tombMap)) merged.push(attachCloudFlag(l));
            return;
        }
        const lDeleted = l ? isItemDeletedByTombstone(l, tombMap) : false;
        const cDeleted = c ? isItemDeletedByTombstone(c, tombMap) : false;
        if (lDeleted || cDeleted) {
            if (c && !cDeleted) merged.push(attachCloudFlag(c));
            else if (l && !lDeleted) merged.push(attachCloudFlag(l));
            return;
        }
        if (l && c) {
            const lTs = parseIsoTs(l.updatedAt);
            const cTs = parseIsoTs(c.updatedAt);
            const validL = Number.isFinite(lTs) ? lTs : 0;
            const validC = Number.isFinite(cTs) ? cTs : 0;
            const winner = validL >= validC ? l : c;
            merged.push(attachCloudFlag(winner));
        } else if (l) merged.push(attachCloudFlag(l));
        else if (c) merged.push(attachCloudFlag(c));
    });
    return merged;
}

function areExpenseListsEqual(listA, listB) {
    if (!Array.isArray(listA) || !Array.isArray(listB)) return false;
    if (listA.length !== listB.length) return false;
    const mapA = new Map(listA.map(x => [String(x.id), x]));
    const mapB = new Map(listB.map(x => [String(x.id), x]));
    if (mapA.size !== mapB.size) return false;
    for (const [id, a] of mapA.entries()) {
        const b = mapB.get(id);
        if (!b) return false;
        if (
            String(a.date || '') !== String(b.date || '') ||
            String(a.dayLabel || '') !== String(b.dayLabel || '') ||
            String(a.payer || '') !== String(b.payer || '') ||
            String(a.category || '') !== String(b.category || '') ||
            String(a.expType || '') !== String(b.expType || '') ||
            String(a.name || '') !== String(b.name || '') ||
            String(a.currency || '') !== String(b.currency || '') ||
            Number(a.amount || 0) !== Number(b.amount || 0) ||
            Number(a.rate100ToBase || 0) !== Number(b.rate100ToBase || 0) ||
            String(a.updatedAt || '') !== String(b.updatedAt || '') ||
            String(a.createdBy || '') !== String(b.createdBy || '') ||
            String(a.updatedBy || '') !== String(b.updatedBy || '') ||
            String(a.lastDiffSummary || '') !== String(b.lastDiffSummary || '') ||
            JSON.stringify(a.splitWith || []) !== JSON.stringify(b.splitWith || []) ||
            JSON.stringify(a.splitShares || {}) !== JSON.stringify(b.splitShares || {}) ||
            Boolean(a.cloudSynced) !== Boolean(b.cloudSynced) ||
            Boolean(a.detachedFromCloud) !== Boolean(b.detachedFromCloud) ||
            String(a.cloudId || '') !== String(b.cloudId || '')
        ) {
            return false;
        }
    }
    return true;
}

function normalizeImportedExpenseList(rawList, options = {}) {
    if (!Array.isArray(rawList)) return [];
    const fromCloud = Boolean(options.fromCloud);
    const validDays = new Set(dayMetaList.map(d => d.dayLabel));
    return rawList.reduce((acc, row, idx) => {
        const amt = parseFloat(row?.amount);
        if (!row || isNaN(amt) || amt < 0) return acc;
        const rawCurr = String(row.currency || '').trim().toUpperCase();
        const currency = rawCurr || BASE_CURR;
        const parsedItemRate = parseFloat(row.rate100ToBase ?? row.rateJPY100);
        const dayLabel = validDays.has(row.dayLabel) ? row.dayLabel : dayMetaList[0].dayLabel;
        const meta = dayMetaList.find(d => d.dayLabel === dayLabel) || dayMetaList[0];
        const payer = String(row.payer || '').trim() || ALL_MEMBERS[0];
        const splitWith = Array.isArray(row.splitWith) && row.splitWith.length ? row.splitWith : (row.expType === 'personal' ? [payer] : [...ALL_MEMBERS]);
        let parsedSplitShares = undefined;
        if (row.splitShares && typeof row.splitShares === 'object' && !Array.isArray(row.splitShares)) {
            parsedSplitShares = row.splitShares;
        } else if (typeof row.splitShares === 'string' && row.splitShares.trim()) {
            try {
                const tmp = JSON.parse(row.splitShares);
                if (tmp && typeof tmp === 'object' && !Array.isArray(tmp)) parsedSplitShares = tmp;
            } catch {}
        }
        acc.push({
            id: String(row.id || `gas_${Date.now()}_${idx}`).trim(),
            date: String(row.date || meta.date).trim(),
            dayLabel, payer,
            category: String(row.category || DEFAULT_CATEGORIES[0]).trim(),
            expType: resolveExpenseType({ payer, splitWith }),
            splitWith, splitShares: parsedSplitShares,
            name: String(row.name || row.category || '消費').trim(),
            currency, amount: amt,
            ...(Number.isFinite(parsedItemRate) && parsedItemRate > 0 ? { rate100ToBase: Number(parsedItemRate.toFixed(4)) } : {}),
            ...(!(!fromCloud && row.detachedFromCloud === true) && row.cloudId ? { cloudId: String(row.cloudId).trim() } : {}),
            ...(fromCloud || (row.detachedFromCloud !== true && (row.cloudSynced === true || Boolean(row.cloudId))) ? { cloudSynced: true } : {}),
            ...(!fromCloud && row.detachedFromCloud === true ? { detachedFromCloud: true } : {}),
            ...(row.createdBy ? { createdBy: String(row.createdBy).trim() } : {}),
            ...(row.createdAt ? { createdAt: String(row.createdAt).trim() } : {}),
            ...(row.updatedBy ? { updatedBy: String(row.updatedBy).trim() } : {}),
            ...(row.lastDiffSummary ? { lastDiffSummary: String(row.lastDiffSummary).trim() } : {}),
            updatedAt: row.updatedAt || row.updated_at || undefined
        });
        return acc;
    }, []);
}

let lastCloudSyncBadgeState = { text: '', type: 'secondary' };

function getUnifiedSyncState(overrideText = null, overrideType = null) {
    const autoEnabled = isCloudAutoSyncEnabled();
    const held = autoEnabled && (isSyncHeldUntilAction() || isProtectedHoldRequired());

    if (!autoEnabled) {
        return {
            key: 'stopped',
            badgeText: '自動同步已關閉',
            btnText: '開啟自動同步'
        };
    }

    if (held) {
        const heldText = (overrideType === 'held' && overrideText)
            ? overrideText
            : getArmedHoldBadgeText();
        return {
            key: 'held',
            badgeText: heldText,
            btnText: '待機中'
        };
    }

    const text = overrideText !== null ? overrideText : lastCloudSyncBadgeState.text;
    const type = overrideType !== null ? overrideType : lastCloudSyncBadgeState.type;

    return {
        key: type || 'secondary',
        badgeText: text,
        btnText: '停止自動同步'
    };
}

function renderSyncIndicators(overrideText = null, overrideType = null) {
    if (overrideText !== null || overrideType !== null) {
        lastCloudSyncBadgeState = {
            text: overrideText !== null ? overrideText : lastCloudSyncBadgeState.text,
            type: overrideType !== null ? overrideType : lastCloudSyncBadgeState.type
        };
    }

    const state = getUnifiedSyncState(overrideText, overrideType);

    // A. 右上角狀態徽章 (#cloudSyncStatusBadge) — 保留原色系
    const badge = document.getElementById('cloudSyncStatusBadge');
    if (badge) {
        if (state.key === 'stopped') {
            badge.className = 'badge border flex-shrink-0 is-auto-sync-stopped';
            badge.innerHTML = `<i class="fas fa-pause-circle me-1"></i>${escapeHtmlAttr(state.badgeText)}`;
        } else if (state.key === 'held') {
            badge.className = 'badge border flex-shrink-0 is-sync-held';
            badge.innerHTML = `<i class="fas fa-hourglass-half me-1"></i>${escapeHtmlAttr(state.badgeText)}`;
        } else if (!state.badgeText) {
            badge.classList.add('d-none');
        } else {
            const cls = {
                success: 'bg-success-subtle text-success-emphasis',
                syncing: 'bg-primary-subtle text-primary-emphasis',
                error: 'bg-danger-subtle text-danger-emphasis'
            }[state.key] || 'bg-secondary-subtle text-dark';
            badge.className = `badge border flex-shrink-0 ${cls}`;
            if (state.badgeText === '已同步' && state.key === 'success') {
                const nowStr = new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
                badge.textContent = `已同步 ${nowStr}`;
            } else {
                badge.textContent = state.badgeText;
            }
        }
    }

    // B. 雲端設定欄旁快捷鈕 (#suiteHeaderQuickSyncBtn) — 保留原色系
    const autoEnabled = state.key !== 'stopped';
    const isArmed = state.key === 'held';
    document.getElementById('autoSyncToggleBtn')?.classList.toggle('is-stopped', !autoEnabled);
    const lbl = document.getElementById('autoSyncToggleLabel');
    if (lbl) lbl.textContent = autoEnabled ? '停止 Google Sheet 自動同步' : '恢復自動同步';

    const hBtn = document.getElementById('suiteHeaderQuickSyncBtn');
    if (hBtn) {
        hBtn.classList.toggle('is-stopped', !autoEnabled);
        hBtn.classList.toggle('is-armed', isArmed);
    }
    const hLbl = document.getElementById('suiteHeaderQuickSyncLabel');
    if (hLbl) hLbl.textContent = state.btnText;
    document.getElementById('autoSyncStoppedBanner')?.classList.toggle('is-visible', !autoEnabled);
}

function updateCloudSyncBadge(text, type = 'secondary') {
    renderSyncIndicators(text, type);
}

function syncAutoSyncControlsUI() {
    renderSyncIndicators();
}

function saveGasSyncUrl(val) {
    const clean = String(val || '').trim();
    customGasUrlOverride = clean;
    const inp = document.getElementById('gasSyncUrlInput');
    if (inp) inp.value = clean || TRIP_CONFIG.defaultGasWebAppUrl;
    if (clean && isCloudAutoSyncEnabled() && !isProtectedHoldRequired() && !isSyncHeldUntilAction()) {
        syncFromGoogleSheet(true);
        showCopyToast('<i class="fas fa-check-circle text-success me-1"></i> 已套用自訂 GAS 網址並開始同步', 2200);
    } else if (clean && isCloudAutoSyncEnabled()) {
        renderSyncIndicators();
        showCopyToast('<i class="fas fa-check-circle text-success me-1"></i> 已套用自訂 GAS 網址（目前為待機中）', 2200);
    } else if (!clean) {
        showCopyToast('<i class="fas fa-undo text-primary me-1"></i> 已恢復使用預設 GAS 網址', 2200);
    } else {
        showCopyToast('<i class="fas fa-check-circle text-success me-1"></i> 已變更 GAS 網址（自動同步已暫停）', 2200);
    }
}

function flushPendingMutationsToCloud(reasonLabel = '恢復自動同步') {
    const pending = getOfflinePendingState();
    const editedIds = getPendingEditedIds();
    const cloudDelIds = getPendingCloudDeleteIds();
    if (!pending?.hasChanges && editedIds.size === 0 && cloudDelIds.size === 0) return false;
    if (!isCloudAutoSyncEnabled() || !getGasSyncUrl() || isBrowserOffline() || isLocalClearedState()) return false;

    const mergedIds = new Set([...(pending?.touchedIds || []), ...editedIds]);
    setSyncHeldUntilAction(false);
    enqueueCloudSync({
        silent: false,
        mergeBeforePush: true,
        forceOverwrite: false,
        touchedIds: mergedIds
    });
    showCopyToast(`<i class="fas fa-cloud-upload-alt text-primary me-1"></i> ${reasonLabel}，正在自動上傳離線／暫停期間的變更...`);
    return true;
}

function onAutoSyncToggleButtonClick() {
    if (isCloudAutoSyncEnabled()) {
        setSyncHeldUntilAction(false);
        localStorage.setItem(SK.gasAutoSync, 'false');
        syncAutoSyncControlsUI();
        showCopyToast(`<i class="fas fa-pause-circle text-warning me-1"></i> 已停止 Google Sheet 自動同步`);
        return;
    }

    localStorage.setItem(SK.gasAutoSync, 'true');

    if (isProtectedHoldRequired()) {
        setSyncHeldUntilAction(true);
        syncAutoSyncControlsUI();
        const holdLabel = getArmedHoldBadgeText();
        updateCloudSyncBadge(holdLabel, 'held');
        showCopyToast(`<i class="fas fa-hourglass-half text-warning me-1"></i> 已恢復自動同步（${holdLabel}）`);
        return;
    }

    if (!getGasSyncUrl() || isBrowserOffline()) {
        setSyncHeldUntilAction(false);
        syncAutoSyncControlsUI();
        updateCloudSyncBadge(hasPendingLocalMutations() ? '離線待自動上傳' : '離線待連線', 'secondary');
        showCopyToast(`<i class="fas fa-wifi text-warning me-1"></i> 已開啟自動同步，將於恢復連線後自動對齊`);
        return;
    }

    if (hasPendingLocalMutations()) {
        setSyncHeldUntilAction(false);
        syncAutoSyncControlsUI();
        flushPendingMutationsToCloud('已恢復自動同步');
        return;
    }

    setSyncHeldUntilAction(false);
    syncAutoSyncControlsUI();
    syncFromGoogleSheet(false);
}

function applyUploadPrivatePrefChange(next) {
    setUploadPrivatePref(next);
    const records = getExpenses();
    const localOnlyPrivates = records.filter(x => isLocalOnlyPrivateExpense(x) && x.detachedFromCloud !== true);
    const privIds = localOnlyPrivates.map(x => String(x.id));

    if (next) {
        if (privIds.length > 0) {
            const nowIso = new Date().toISOString();
            const privSet = new Set(privIds);
            const unlockedRecords = records.map(x =>
                privSet.has(String(x.id)) ? { ...x, updatedAt: nowIso } : x
            );
            localStorage.setItem(SK.expenses, JSON.stringify(unlockedRecords));
            unmarkExpensesDeleted(privIds);
            clearPendingCloudDeleteIds(privIds);
            markExpensesEdited(privIds);
        }
        const canSyncNow = isCloudAutoSyncEnabled()
            && Boolean(getGasSyncUrl())
            && !isBrowserOffline()
            && !isLocalClearedState()
            && !isSyncHeldUntilAction()
            && !isProtectedHoldRequired();

        if (canSyncNow) {
            enqueueCloudSync({ silent: false, mergeBeforePush: true, forceOverwrite: false, touchedIds: new Set(privIds) });
            showCopyToast(`<i class="fas fa-user-check text-primary me-1"></i> 已開啟個人帳同步（已排入上傳佇列）`, 2600);
        } else {
            if (privIds.length > 0) markOfflinePendingMutation({ touchedIds: privIds });
            showCopyToast(`<i class="fas fa-user-check text-warning me-1"></i> 已開啟個人帳同步（待連線或恢復自動同步後上傳）`, 3000);
        }
        updateCalculations(false);
    } else {
        if (privIds.length > 0) {
            clearPendingEditedIds(privIds);
            const privSet = new Set(privIds);
            privSet.forEach(id => pendingSyncBatch.touchedIds.delete(id));
            const st = getOfflinePendingState();
            if (st && Array.isArray(st.touchedIds)) {
                const nextTouched = st.touchedIds.filter(id => !privSet.has(String(id)));
                if (nextTouched.length === 0 && !st.hasDelete) {
                    clearOfflinePendingState();
                } else {
                    localStorage.setItem(SK.offlinePending, JSON.stringify({
                        ...st,
                        hasChanges: nextTouched.length > 0 || Boolean(st.hasDelete),
                        touchedIds: nextTouched
                    }));
                }
            }
        }
        updateCalculations(false);
        showCopyToast(`<i class="fas fa-user-lock text-secondary me-1"></i> 已關閉個人帳同步（新個人帳僅留本機）`, 2600);
    }
}

function onToggleUploadPrivatePref() {
    const next = !shouldUploadPrivateExpenses();
    const privateCount = getExpenses().filter(x => isLocalOnlyPrivateExpense(x) && x.detachedFromCloud !== true).length;
    showActionConfirmModal({
        titleHtml: next
            ? `<i class="fas fa-user-check text-primary me-2"></i>確認開啟個人帳同步`
            : `<i class="fas fa-user-lock text-warning me-2"></i>確認關閉個人帳同步`,
        descHtml: next
            ? `開啟後，本機現有 <b>${privateCount}</b> 筆與之後新增的個人帳都會同步至雲端（已連線裝置可見）。<div class="app-callout is-warning is-compact mt-2"><span class="app-callout-icon"><i class="fas fa-info"></i></span><div class="app-callout-body">已上傳的個人帳不會隨開關自動移除，<strong style="color: #b91c1c !important; font-weight: 700 !important; text-decoration: underline;">需手動移除</strong>。</div></div>`
            : `關閉後，之後新增的個人帳不會再上傳至雲端。<div class="app-callout is-warning is-compact mt-2"><span class="app-callout-icon"><i class="fas fa-info"></i></span><div class="app-callout-body">關閉不會清除雲端紀錄，已上傳的個人帳<strong style="color: #b91c1c !important; font-weight: 700 !important; text-decoration: underline;">需手動移除</strong>。</div></div>`,
        buttons: [
            {
                variant: 'primary',
                label: next ? '<i class="fas fa-check me-1"></i> 確定開啟個人帳同步' : '<i class="fas fa-user-lock me-1"></i> 確定關閉個人帳同步',
                sublabel: next ? '上傳個人帳紀錄。' : '個人帳僅留本機，不再上傳至雲端。',
                onClick: () => applyUploadPrivatePrefChange(next)
            },
            {
                variant: 'secondary',
                label: '取消',
                sublabel: next ? '維持目前僅留本機狀態。' : '維持目前同步個人帳狀態。'
            }
        ]
    });
}

async function syncFromGoogleSheet(silent = false, options = {}) {
    if (!options.forcePull) {
        try { await cloudSyncQueue; } catch {}
    }
    const url = getGasSyncUrl();
    if (!url) {
        if (!silent) alert('請先貼上 Google Apps Script Web App 網址。');
        return false;
    }
    if (isLocalClearedState() && !options.forcePull) return false;

    const badge = document.getElementById('cloudSyncStatusBadge');
    if (badge) badge.classList.remove('d-none');
    updateCloudSyncBadge('雲端讀取中...', 'syncing');

    try {
        const sep = url.includes('?') ? '&' : '?';
        const reqUrl = `${url}${sep}action=read&tripId=${encodeURIComponent(TRIP_CONFIG.tripId)}&_t=${Date.now()}`;
        const res = await fetch(reqUrl, { method: 'GET', cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rawText = await res.text();
        let data;
        try {
            data = JSON.parse(rawText);
        } catch {
            throw new Error('雲端回傳格式非有效 JSON，請確認 GAS 網址與部署權限');
        }
        if (!data || data.ok === false) throw new Error(data?.error || '雲端讀取失敗');

        const mode = options.pullMode === 'replace' ? 'replace' : 'merge';
        const isManualMergePull = Boolean(options.forcePull && mode === 'merge');
        const localOwnTombMap = getTombstoneMap();
        const tombMap = mode === 'replace' ? new Map() : new Map(localOwnTombMap);
        if (mode !== 'replace' && Array.isArray(data.deletedTombstones)) {
            data.deletedTombstones.forEach(t => { if (t?.id) tombMap.set(String(t.id).trim(), t); });
            persistTombstoneMap(tombMap);
        }

        const rawExpenses = Array.isArray(data) ? data : (Array.isArray(data.expenses) ? data.expenses : (Array.isArray(data.data) ? data.data : []));
        const normalizedCloud = normalizeImportedExpenseList(rawExpenses, { fromCloud: true });
        const prevAllLocal = getExpenses();

        const incomingRestoredAt = data.restoredAt || data.overwriteAt;
        if (!options.forcePull && isCloudResetNewerThanSeen(data.resetAt)) {
            if (prevAllLocal.length > 0) {
                updateCloudSyncBadge('雲端已重置（待確認）', 'held');
                promptCloudResetDecision({
                    cloudResetAt: data.resetAt,
                    cloudExpenses: normalizedCloud,
                    rate100: parseFloat(data.rate100ToBase || data.rateJPY100),
                    settingsData: data
                });
                return false;
            }
            setLastSeenResetAt(data.resetAt);
        } else if (data.resetAt && (mode === 'replace' || options.forcePull)) {
            setLastSeenResetAt(data.resetAt);
        }

        if (!options.forcePull && isCloudRestoredNewerThanSeen(incomingRestoredAt)) {
            if (prevAllLocal.length > 0) {
                updateCloudSyncBadge('雲端已覆蓋（待確認）', 'held');
                promptCloudOverwriteDecision({
                    cloudRestoredAt: incomingRestoredAt,
                    cloudExpenses: normalizedCloud,
                    rate100: parseFloat(data.rate100ToBase || data.rateJPY100),
                    settingsData: data
                });
                return false;
            }
            setLastSeenRestoredAt(incomingRestoredAt);
        } else if (incomingRestoredAt && (mode === 'replace' || options.forcePull)) {
            setLastSeenRestoredAt(incomingRestoredAt);
        }

        if (mode === 'replace') {
            unmarkExpensesDeleted(normalizedCloud.map(i => i.id));
            clearPendingEditedIds(normalizedCloud.map(i => i.id));
        }

        const isValidExpenseItem = item => {
            if (!item || typeof item !== 'object') return false;
            const id = String(item.id || '').trim();
            if (!id) return false;
            const amt = Number(item.amount ?? item.baseAmount ?? item.total ?? 0);
            return Number.isFinite(amt) && amt >= 0;
        };

        // 排除正處於 2 秒延遲刪除緩衝區內的項目，避免拉取時瞬間復活
        const pendingBufferIds = new Set(pendingDeleteBuffer.map(e => String(e.item.id)));
        const cleanCloud = normalizedCloud.filter(i => isValidExpenseItem(i) && !pendingBufferIds.has(String(i.id)));
        const cloudList = mode === 'replace'
            ? cleanCloud
            : cleanCloud.filter(i => !isItemDeletedByTombstone(i, tombMap));
        const cleanLocal = prevAllLocal.filter(isValidExpenseItem);
        const localPrivateOnly = cleanLocal.filter(i => isLocalOnlyPrivateExpense(i));
        const effectiveLocalTombMap = isManualMergePull ? localOwnTombMap : tombMap;
        const localList = cleanLocal.filter(i => isLocalOnlyPrivateExpense(i) || !isItemDeletedByTombstone(i, effectiveLocalTombMap));
        const keptFromCloudItems = [];

        let nextList;
        if (mode === 'replace') {
            const cloudIds = new Set(cloudList.map(i => String(i.id)));
            nextList = [...localPrivateOnly.filter(i => !cloudIds.has(String(i.id))), ...cloudList];
        } else {
            nextList = mergeExpensesLists(localList, cloudList, effectiveLocalTombMap, {
                allowKeepMissingCloud: isManualMergePull,
                onKeptFromCloud: detachedItem => {
                    keptFromCloudItems.push(detachedItem);
                    appendLocalOpLog('detach_local', detachedItem, `雲端已不存在，保留為僅本機 [${detachedItem.id}]`);
                }
            }).filter(i => {
                if (!isValidExpenseItem(i)) return false;
                if (isLocalOnlyPrivateExpense(i)) return true;
                return !isItemDeletedByTombstone(i, tombMap);
            });
        }

        if (options.forcePull && localList.length > 0) {
            captureFullLedgerToLocalVault();
        }

        const prevById = new Map(prevAllLocal.map(x => [String(x.id), JSON.stringify(x)]));
        const changedDayLabels = nextList
            .filter(x => prevById.get(String(x.id)) !== JSON.stringify(x))
            .map(x => x.dayLabel)
            .filter(Boolean);

        const hasListDiff = !areExpenseListsEqual(prevAllLocal, nextList);
        isApplyingCloudData = true;
        try {
            TripSettingsCloudSync.applyCloudSettingsResponse(data, mode === 'replace');
            const cloudRate = parseFloat(data.rate100ToBase || data.rateJPY100);
            if (HAS_FOREIGN_CURR && cloudRate > 0) {
                const rateInput = document.getElementById('rateForeign100');
                const formattedRate = cloudRate.toFixed(2);
                if (rateInput && rateInput.value !== formattedRate) rateInput.value = formattedRate;
                if (localStorage.getItem(SK.rate) !== formattedRate) localStorage.setItem(SK.rate, formattedRate);
            }
            if (hasListDiff) {
                localStorage.setItem(SK.expenses, JSON.stringify(nextList));
                changedDayLabels.forEach(dl => expandedDayGroups.add(dl));
            }
            updateCalculations(false);
            renderLocalVaultUI();
            syncDataSuiteHeaderSummary();
        } finally {
            isApplyingCloudData = false;
        }

        updateCloudSyncBadge('已同步', 'success');
        if (!silent) {
            if (keptFromCloudItems.length > 0) {
                showCopyToast(
                    `<i class="fas fa-info-circle text-info me-1"></i> 已完成合併；${keptFromCloudItems.length} 筆已轉為保留在本機記錄，此記錄只會在執行「整批覆蓋上傳」時才重新上載。`,
                    5200
                );
            } else {
                const modeLabel = mode === 'replace' ? '完整取代' : '對比合併';
                showCopyToast(`<i class="fas fa-cloud-download-alt text-success me-1"></i> 雲端${modeLabel}完成（共 ${nextList.length} 筆）`);
            }
        }
        return true;
    } catch (err) {
        updateCloudSyncBadge('同步失敗', 'error');
        if (!silent) alert(`從雲端拉取失敗：${err.message}`);
        return false;
    }
}

function enqueueCloudSync(options = {}) {
    if (isApplyingCloudData || !getGasSyncUrl()) return cloudSyncQueue;
    // 非強制整批覆蓋上傳時，尊重「停止自動同步」與「待機中」狀態
    if (!options.forceOverwrite) {
        const syncKey = getUnifiedSyncState().key;
        if (syncKey === 'stopped' || syncKey === 'held') {
            renderSyncIndicators();
            return cloudSyncQueue;
        }
    }
    pendingSyncBatch.silent = pendingSyncBatch.silent && (options.silent !== false);
    if (options.forceOverwrite) { pendingSyncBatch.forceOverwrite = true; pendingSyncBatch.mergeBeforePush = false; }
    if (options.clearResetAt) { pendingSyncBatch.clearResetAt = true; }
    if (options.resetAt) { pendingSyncBatch.resetAt = String(options.resetAt); }
    if (options.restoredAt) { pendingSyncBatch.restoredAt = String(options.restoredAt); }
    if (options.touchedIds) options.touchedIds.forEach(id => {
        const sid = String(id || '').trim();
        if (sid) pendingSyncBatch.touchedIds.add(sid);
    });

    clearTimeout(pendingSyncDebounceTimer);
    return new Promise(resolve => {
        const runBatch = () => {
            const snap = { ...pendingSyncBatch, touchedIds: new Set(pendingSyncBatch.touchedIds) };
            pendingSyncBatch = { silent: true, mergeBeforePush: true, forceOverwrite: false, clearResetAt: false, resetAt: '', restoredAt: '', touchedIds: new Set() };
            cloudSyncQueue = cloudSyncQueue.then(async () => {
                const url = getGasSyncUrl();
                if (!url) return;
                if (isBrowserOffline()) {
                    updateCloudSyncBadge('同步失敗', 'error');
                    if (!snap.silent) alert('同步失敗：目前處於離線狀態，請檢查網路連線。');
                    return;
                }
                updateCloudSyncBadge('寫入雲端中...', 'syncing');
                try {
                    let tombMap = getTombstoneMap();
                    const activeEditedIds = new Set([...snap.touchedIds, ...getPendingEditedIds()]);
                    let normCloud = null;

                    if (!snap.forceOverwrite && snap.mergeBeforePush) {
                        const sep = url.includes('?') ? '&' : '?';
                        const pullRes = await fetch(`${url}${sep}action=read&tripId=${encodeURIComponent(TRIP_CONFIG.tripId)}&_t=${Date.now()}`, { cache: 'no-store' });
                        if (!pullRes.ok) throw new Error(`HTTP ${pullRes.status}`);
                        const pull = await pullRes.json();
                        if (pull?.ok === false) throw new Error(pull?.error || '雲端預讀失敗');
                        if (Array.isArray(pull.expenses)) {
                            const normAllCloud = normalizeImportedExpenseList(pull.expenses, { fromCloud: true });
                            if (isCloudResetNewerThanSeen(pull.resetAt)) {
                                if (getExpenses().length > 0) {
                                    markOfflinePendingMutation({
                                        touchedIds: Array.from(snap.touchedIds || []),
                                        hasDelete: getPendingCloudDeleteIds().size > 0
                                    });
                                    updateCloudSyncBadge('雲端已重置（待確認）', 'held');
                                    promptCloudResetDecision({
                                        cloudResetAt: pull.resetAt,
                                        cloudExpenses: normAllCloud,
                                        rate100: parseFloat(pull.rate100ToBase || pull.rateJPY100),
                                        settingsData: pull
                                    });
                                    return;
                                }
                                setLastSeenResetAt(pull.resetAt);
                            }
                            const pullRestoredAt = pull.restoredAt || pull.overwriteAt;
                            if (isCloudRestoredNewerThanSeen(pullRestoredAt)) {
                                if (getExpenses().length > 0) {
                                    markOfflinePendingMutation({
                                        touchedIds: Array.from(snap.touchedIds || []),
                                        hasDelete: getPendingCloudDeleteIds().size > 0
                                    });
                                    updateCloudSyncBadge('雲端已覆蓋（待確認）', 'held');
                                    promptCloudOverwriteDecision({
                                        cloudRestoredAt: pullRestoredAt,
                                        cloudExpenses: normAllCloud,
                                        rate100: parseFloat(pull.rate100ToBase || pull.rateJPY100),
                                        settingsData: pull
                                    });
                                    return;
                                }
                                setLastSeenRestoredAt(pullRestoredAt);
                            }
                            tombMap = getTombstoneMap();
                            if (Array.isArray(pull.deletedTombstones)) {
                                pull.deletedTombstones.forEach(t => {
                                    if (t?.id) {
                                        const id = String(t.id).trim();
                                        const ts = Number(t.deletedAtTs || parseIsoTs(t.deletedAt) || 0);
                                        const prev = tombMap.get(id);
                                        if (!prev || ts >= prev.deletedAtTs) {
                                            tombMap.set(id, { id, deletedAt: t.deletedAt || new Date(ts).toISOString(), deletedAtTs: ts });
                                        }
                                    }
                                });
                                persistTombstoneMap(tombMap);
                            }
                            const uploadPrivPre = shouldUploadPrivateExpenses();
                            const pendingDelPre = getPendingCloudDeleteIds();
                           const latestLocal = getExpenses().filter(x => {
                                if (x?.detachedFromCloud === true) return true;
                                if (isLocalOnlyPrivateExpense(x) && !uploadPrivPre) return true;
                                const id = String(x.id);
                                if (pendingDelPre.has(id)) return false;
                                return !isItemDeletedByTombstone(x, tombMap);
                            });
                            const pendingBufferPre = new Set(pendingDeleteBuffer.map(e => String(e.item.id)));
                            normCloud = normAllCloud.filter(x => {
                                const id = String(x.id);
                                return !pendingDelPre.has(id) && !pendingBufferPre.has(id) && !isItemDeletedByTombstone(x, tombMap);
                            });
                            // 檢查本次使用者修改且準備增量同步的紀錄，是否已在雲端不存在
                            const cloudIdSet = new Set(normAllCloud.map(x => String(x.id)));
                            const missingEditedItems = latestLocal.filter(x => {
                                const id = String(x.id);
                                return activeEditedIds.has(id)
                                    && !x.detachedFromCloud
                                    && !isLocalOnlyPrivateExpense(x)
                                    && x.cloudSynced === true
                                    && Boolean(x.cloudId)
                                    && !cloudIdSet.has(id)
                                    && !pendingDelPre.has(id)
                                    && !pendingBufferPre.has(id);
                            });

                            for (const missingItem of missingEditedItems) {
                                const choice = await promptMissingCloudRecordDecision(missingItem);
                                if (choice === 'cancel') {
                                    updateCloudSyncBadge('已取消同步', 'secondary');
                                    return;
                                }
                                if (choice === 'local') {
                                    const detached = detachItemToLocalOnly(missingItem);
                                    const allLocalNow = getExpenses().map(x => String(x.id) === String(missingItem.id) ? detached : x);
                                    localStorage.setItem(SK.expenses, JSON.stringify(allLocalNow));
                                    clearPendingEditedIds([String(missingItem.id)]);
                                    activeEditedIds.delete(String(missingItem.id));
                                    const idx = latestLocal.findIndex(x => String(x.id) === String(missingItem.id));
                                    if (idx >= 0) latestLocal[idx] = detached;
                                    appendLocalOpLog('detach_local', detached, `雲端已不存在，使用者選擇改存僅本機 [${detached.id}]`);
                                }
                            }

                            const mergedLocal = mergeExpensesLists(latestLocal, normCloud, tombMap);
                            const beforeMergeMap = new Map(getExpenses().map(x => [String(x.id), JSON.stringify(x)]));
                            const mergedChangedDays = mergedLocal
                                .filter(x => beforeMergeMap.get(String(x.id)) !== JSON.stringify(x))
                                .map(x => x.dayLabel)
                                .filter(Boolean);
                            const listDiff = !areExpenseListsEqual(getExpenses(), mergedLocal);
                            isApplyingCloudData = true;
                            try {
                                TripSettingsCloudSync.applyCloudSettingsResponse(pull, false);
                                if (listDiff) {
                                    localStorage.setItem(SK.expenses, JSON.stringify(mergedLocal));
                                    mergedChangedDays.forEach(dl => expandedDayGroups.add(dl));
                                }
                                updateCalculations(false);
                                renderLocalVaultUI();
                                syncDataSuiteHeaderSummary();
                            } finally {
                                isApplyingCloudData = false;
                            }
                        }
                    }

                    const latestTombMap = getTombstoneMap();
                    latestTombMap.forEach((v, k) => {
                        const prev = tombMap.get(k);
                        if (!prev || v.deletedAtTs >= prev.deletedAtTs) tombMap.set(k, v);
                    });

                    const uploadPriv = shouldUploadPrivateExpenses();
                    const pendingCloudDel = getPendingCloudDeleteIds();
                    const finalEditedIds = new Set([...activeEditedIds, ...getPendingEditedIds()]);
                    const currentLocalList = getExpenses().filter(x => {
                        const id = String(x.id);
                        return !pendingCloudDel.has(id) && !isItemDeletedByTombstone(x, tombMap);
                    });
                    const syncableLocalList = (uploadPriv
                        ? currentLocalList
                        : currentLocalList.filter(x => !isLocalOnlyPrivateExpense(x))
                    ).filter(x => x?.detachedFromCloud !== true);
                    const skippedLocalOnlyCount = Math.max(0, currentLocalList.length - syncableLocalList.length);
                    const rate100 = parseFloat(document.getElementById('rateForeign100')?.value) || DEFAULT_RATE;
                    const meta = TripSettingsCloudSync.readLocalSettingsMeta();
                    const nowIso = new Date().toISOString();

                    let requestPayload;
                    let syncedSummaryCount = 0;
                    let uploadedCount = 0;
                    let deletedCount = 0;
                    let acknowledgedDeletedIds = [];

                    if (snap.forceOverwrite) {
                        const hasAnyLocalExpenses = getExpenses().length > 0;
                        const isEmptyClearPush = syncableLocalList.length === 0 && !hasAnyLocalExpenses;
                        const effectiveResetAt = snap.resetAt || (isEmptyClearPush ? nowIso : undefined);
                        const effectiveRestoredAt = !isEmptyClearPush ? (snap.restoredAt || nowIso) : undefined;
                        requestPayload = {
                            action: isEmptyClearPush ? 'clear' : 'syncAll',
                            tripId: TRIP_CONFIG.tripId,
                            tripTitle: TRIP_CONFIG.tripTitle,
                            baseCurrency: BASE_CURR,
                            foreignCurrency: HAS_FOREIGN_CURR ? FOREIGN_CURR : BASE_CURR,
                            rate100ToBase: rate100,
                            settings: meta.settings,
                            settingsUpdatedAt: meta.updatedAt || nowIso,
                            expenses: syncableLocalList,
                            deletedTombstones: Array.from(tombMap.values()),
                            forceOverwrite: true,
                            clearResetAt: Boolean(snap.clearResetAt),
                            ...(effectiveResetAt ? { resetAt: effectiveResetAt } : {}),
                            ...(effectiveRestoredAt ? { restoredAt: effectiveRestoredAt } : {}),
                            updatedAt: nowIso
                        };
                        uploadedCount = syncableLocalList.length;
                        deletedCount = pendingCloudDel.size;
                        syncedSummaryCount = uploadedCount;
                        acknowledgedDeletedIds = Array.from(pendingCloudDel);
                    } else {
                        const localById = new Map(syncableLocalList.map(it => [String(it.id), it]));
                        const cloudById = Array.isArray(normCloud) ? new Map(normCloud.map(it => [String(it.id), it])) : null;
                        const upsertsMap = new Map();

                        finalEditedIds.forEach(id => {
                            const sid = String(id);
                            if (pendingCloudDel.has(sid) || tombMap.has(sid)) return;
                            const item = localById.get(sid);
                            if (item && !isItemDeletedByTombstone(item, tombMap)) {
                                upsertsMap.set(sid, item);
                            }
                        });

                        if (cloudById) {
                            syncableLocalList.forEach(item => {
                                const id = String(item.id);
                                if (!cloudById.has(id) && !pendingCloudDel.has(id) && !isItemDeletedByTombstone(item, tombMap)) {
                                    upsertsMap.set(id, item);
                                }
                            });
                        }

                        const deletedIdSet = new Set();
                        tombMap.forEach((tomb, id) => {
                            if (finalEditedIds.has(id) || pendingCloudDel.has(id) || (cloudById && cloudById.has(id))) {
                                deletedIdSet.add(id);
                            }
                        });
                        pendingCloudDel.forEach(id => deletedIdSet.add(id));
                        const deletedIds = Array.from(deletedIdSet);
                        acknowledgedDeletedIds = deletedIds;

                        const upserts = Array.from(upsertsMap.values());
                        uploadedCount = upserts.length;
                        deletedCount = deletedIds.length;
                        syncedSummaryCount = uploadedCount + deletedCount;
                        requestPayload = {
                            action: 'syncDelta',
                            tripId: TRIP_CONFIG.tripId,
                            tripTitle: TRIP_CONFIG.tripTitle,
                            baseCurrency: BASE_CURR,
                            foreignCurrency: HAS_FOREIGN_CURR ? FOREIGN_CURR : BASE_CURR,
                            rate100ToBase: rate100,
                            settings: meta.settings,
                            settingsUpdatedAt: meta.updatedAt || nowIso,
                            upserts: upserts,
                            deletedIds: deletedIds,
                            deletedTombstones: Array.from(tombMap.values()),
                            forceOverwrite: false,
                            clearResetAt: Boolean(snap.clearResetAt),
                            updatedAt: nowIso
                        };
                    }

                    const postRes = await fetch(url, {
                        method: 'POST', keepalive: true, headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                        body: JSON.stringify(requestPayload)
                    });
                    if (!postRes.ok) throw new Error(`HTTP ${postRes.status}`);
                    const res = await postRes.json();
                    if (!res || res.ok === false) throw new Error(res?.error || '寫入失敗');

                    if (res.restoredAt || res.overwriteAt) {
                        setLastSeenRestoredAt(res.restoredAt || res.overwriteAt);
                    }
                    if (Array.isArray(res.deletedTombstones)) {
                        const syncedTombMap = getTombstoneMap();
                        res.deletedTombstones.forEach(t => {
                            if (t?.id) {
                                const id = String(t.id).trim();
                                const ts = Number(t.deletedAtTs || parseIsoTs(t.deletedAt) || 0);
                                const prev = syncedTombMap.get(id);
                                if (!prev || ts >= prev.deletedAtTs) {
                                    syncedTombMap.set(id, { id, deletedAt: t.deletedAt || new Date(ts).toISOString(), deletedAtTs: ts });
                                }
                            }
                        });
                        persistTombstoneMap(syncedTombMap);
                    }

                    const pushedIdSet = new Set(
                        snap.forceOverwrite
                            ? syncableLocalList.map(x => String(x.id))
                            : (requestPayload?.upserts || []).map(x => String(x.id))
                    );
                    if (pushedIdSet.size > 0) {
                        const latestAfterPush = getExpenses();
                        let anyFlagUpdated = false;
                        const markedList = latestAfterPush.map(x => {
                            const sid = String(x.id);
                            if (pushedIdSet.has(sid) && (!x.cloudSynced || !x.cloudId)) {
                                anyFlagUpdated = true;
                                return { ...x, cloudSynced: true, cloudId: x.cloudId || sid };
                            }
                            return x;
                        });
                        if (anyFlagUpdated) {
                            isApplyingCloudData = true;
                            try {
                                localStorage.setItem(SK.expenses, JSON.stringify(markedList));
                                updateCalculations(false);
                            } finally {
                                isApplyingCloudData = false;
                            }
                        }
                    }

                    const currentEdited = getPendingEditedIds();
                    finalEditedIds.forEach(id => currentEdited.delete(String(id)));
                    localStorage.setItem(SK.pendingEdited, JSON.stringify([...currentEdited]));
                    if (acknowledgedDeletedIds.length > 0) {
                        clearPendingCloudDeleteIds(acknowledgedDeletedIds);
                        appendLocalOpLog('sync_delete', { id: acknowledgedDeletedIds[0], name: `雲端刪除確認 (${acknowledgedDeletedIds.length} 筆)` }, `IDs: ${acknowledgedDeletedIds.join(', ')}`);
                    }
                    if (getPendingCloudDeleteIds().size === 0 && currentEdited.size === 0) {
                        clearOfflinePendingState();
                    }

                    updateCloudSyncBadge('已同步', 'success');
                    if (!snap.silent) {
                        const skippedNote = skippedLocalOnlyCount > 0 ? `（略過 ${skippedLocalOnlyCount} 筆僅本機帳）` : '';
                        const msg = snap.forceOverwrite
                            ? `已整批覆蓋上傳 ${uploadedCount} 筆至雲端${skippedNote}！`
                            : (deletedCount > 0
                                ? `已增量上傳 ${uploadedCount} 筆、同步刪除 ${deletedCount} 筆${skippedNote}！`
                                : `已增量上傳 ${uploadedCount} 筆至雲端${skippedNote}！`);
                        showCopyToast(`<i class="fas fa-cloud-upload-alt text-success me-1"></i> ${msg}`);
                    }
                } catch (e) {
                    updateCloudSyncBadge('同步失敗', 'error');
                    if (!snap.silent) alert(`同步失敗：${e.message}`);
                }
            }).then(resolve, resolve);
        };
        if (options.immediate) {
            runBatch();
        } else {
            pendingSyncDebounceTimer = setTimeout(runBatch, 300);
        }
    });
}

function saveExpenses(data, options = {}) {
    localStorage.setItem(SK.expenses, JSON.stringify(data));
    if (!isApplyingCloudData) {
        if (options.touchedIds) markExpensesEdited(Array.from(options.touchedIds));
        const autoEnabled = isCloudAutoSyncEnabled();
        if (autoEnabled && (isSyncHeldUntilAction() || isProtectedHoldRequired())) {
            clearAllGuardFlags();
        }
        const canSyncNow = autoEnabled && Boolean(getGasSyncUrl()) && !isBrowserOffline();
        if (canSyncNow) {
            enqueueCloudSync({
                silent: options.silent !== false,
                mergeBeforePush: options.mergeBeforePush !== false,
                forceOverwrite: Boolean(options.forceOverwrite),
                touchedIds: options.touchedIds
            });
        } else {
            markOfflinePendingMutation({
                touchedIds: options.touchedIds || [],
                hasDelete: Boolean(options.hasDelete)
            });
            if (!autoEnabled) {
                updateCloudSyncBadge('自動同步已關閉', 'stopped');
            } else if (isBrowserOffline()) {
                updateCloudSyncBadge('離線待同步', 'secondary');
            }
        }
    }
}

