/* =====================================================================
 * 模組 6：本機操作保險箱 (Local Shadow Vault)
 * ===================================================================== */
const MAX_VAULT_ITEMS = 500, MAX_OP_LOGS = 120;
let localVaultActiveSubtab = 'items';

const getLocalVaultMap = () => {
    try { return new Map(JSON.parse(localStorage.getItem(SK.vaultItems) || '[]').map(e => [String(e.id), e])); } catch { return new Map(); }
};
const getLocalOpLogs = () => { try { return JSON.parse(localStorage.getItem(SK.vaultLogs) || '[]'); } catch { return []; } };
const getLocalVaultMeta = () => { try { return JSON.parse(localStorage.getItem(SK.vaultMeta) || '{}'); } catch { return {}; } };

function appendLocalOpLog(action, item, detail = '', prevItem = null, actorOverride = '') {
    const logs = getLocalOpLogs();
    const actor = String(actorOverride || item?.updatedBy || item?.createdBy || getCurrentOperatorName(item?.payer)).trim();
    const diffSummary = (action === 'update' && prevItem && item) ? formatExpenseDiffSummary(prevItem, item) : '';
    logs.unshift({
        logId: `log_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        timestamp: new Date().toISOString(), action, actor,
        itemId: String(item?.id || ''), itemName: String(item?.name || ''),
        currency: item?.currency || BASE_CURR, amount: Number(item?.amount || 0),
        detail, diffSummary,
        beforeSummary: prevItem ? buildExpenseSnapshotSummary(prevItem) : null,
        afterSummary: (item?.id && item.id !== 'ALL' && action !== 'delete') ? buildExpenseSnapshotSummary(item) : null,
        currentItem: item?.id && item.id !== 'ALL' ? { ...item } : null,
        prevItem: prevItem ? { ...prevItem } : null
    });
    if (logs.length > MAX_OP_LOGS) logs.length = MAX_OP_LOGS;
    localStorage.setItem(SK.vaultLogs, JSON.stringify(logs));
}

function recordLocalVaultMutation(action, item, detail = '', prevItem = null, actorOverride = '') {
    if (isApplyingCloudData || !item?.id) return;
    const id = String(item.id), map = getLocalVaultMap(), ex = map.get(id), now = new Date().toISOString();
    const actor = String(actorOverride || item?.updatedBy || item?.createdBy || getCurrentOperatorName(item?.payer)).trim();
    const diffSummary = (action === 'update' && prevItem) ? formatExpenseDiffSummary(prevItem, item) : (ex?.lastDiffSummary || '');
    const prevHistory = Array.isArray(ex?.history) ? ex.history : [];
    const nextHistory = (action === 'update' && prevItem)
        ? [{ at: now, actor, diffSummary, before: buildExpenseSnapshotSummary(prevItem) }, ...prevHistory].slice(0, 10)
        : prevHistory;
    map.set(id, {
        id,
        origin: action === 'delete' ? (ex?.origin || 'deleted_local') : (action === 'create' || ex?.origin === 'created' ? 'created' : 'edited'),
        deletedInLocal: action === 'delete',
        deletedAt: action === 'delete' ? now : null,
        deletedBy: action === 'delete' ? actor : (ex?.deletedBy || null),
        savedAt: now,
        lastActor: actor,
        lastDiffSummary: diffSummary,
        history: nextHistory,
        item: action === 'delete' ? (ex?.item || item) : { ...item }
    });
    let arr = Array.from(map.values()).sort((a, b) => Date.parse(b.savedAt || 0) - Date.parse(a.savedAt || 0)).slice(0, MAX_VAULT_ITEMS);
    localStorage.setItem(SK.vaultItems, JSON.stringify(arr));
    localStorage.setItem(SK.vaultMeta, JSON.stringify({ ...getLocalVaultMeta(), lastUpdatedAt: now }));
    appendLocalOpLog(action, item, detail, prevItem, actor);
    renderLocalVaultUI();
}

function captureFullLedgerToLocalVault() {
    const records = getExpenses();
    if (!records.length) return alert('目前沒有開支紀錄可備份。');
    const map = getLocalVaultMap(), now = new Date().toISOString();
    records.forEach(it => map.set(String(it.id), { id: String(it.id), origin: 'snapshot', deletedInLocal: false, savedAt: now, item: { ...it } }));
    localStorage.setItem(SK.vaultItems, JSON.stringify(Array.from(map.values()).slice(0, MAX_VAULT_ITEMS)));
    localStorage.setItem(SK.vaultMeta, JSON.stringify({ lastSnapshotAt: now, lastUpdatedAt: now }));
    appendLocalOpLog('snapshot', { id: 'ALL', name: `整批快照 (${records.length} 筆)` });
    renderLocalVaultUI();
    showCopyToast(`<i class="fas fa-shield-alt text-success me-1"></i> 已快照備份 ${records.length} 筆至本機保險箱`);
}

function confirmManualVaultSnapshot() {
    const records = getExpenses();
    if (!records.length) return alert('目前沒有開支紀錄可備份。');
    showActionConfirmModal({
        titleHtml: `<i class="fas fa-camera text-warning me-2"></i>確認手動留底備份`,
        descHtml: `確定要將目前帳本的 <b>${records.length}</b> 筆開支紀錄手動備份至本機保險箱嗎？<br><span class="text-muted small">同 ID 的既有留底項目將會更新為最新快照版本，並記錄操作日誌。</span>`,
        buttons: [
            {
                variant: 'success',
                label: `<i class="fas fa-shield-alt me-1"></i> 確定手動備份（${records.length} 筆）`,
                sublabel: '立即將目前帳本完整留底至本機保險箱。',
                onClick: () => captureFullLedgerToLocalVault()
            },
            {
                variant: 'secondary',
                label: '取消',
                sublabel: '暫不建立手動備份。'
            }
        ]
    });
}

function toggleLocalVaultDrawer() {
    const d = document.getElementById('localVaultDrawer');
    if (!d) return;
    const open = d.classList.toggle('open');
    document.getElementById('toggleVaultDrawerBtn').innerHTML = open ? `<i class="fas fa-chevron-up me-1 text-primary"></i>收合日誌` : `<i class="fas fa-history me-1 text-primary"></i>操作日誌／單筆還原`;
    if (open) renderLocalVaultUI();
}

function switchLocalVaultSubtab(tab) {
    localVaultActiveSubtab = tab;
    document.getElementById('vaultTabBtn-items').classList.toggle('active', tab === 'items');
    document.getElementById('vaultTabBtn-logs').classList.toggle('active', tab === 'logs');
    document.getElementById('vaultSubView-items-wrap').style.display = tab === 'items' ? 'block' : 'none';
    document.getElementById('vaultSubView-logs').style.display = tab === 'logs' ? 'block' : 'none';
}

function restoreSingleItemFromVault(id) {
    const sid = String(id || '').trim();
    const map = getLocalVaultMap(), entry = map.get(sid);
    if (!entry?.item) return;
    const curRecords = getExpenses();
    const existsInLedger = curRecords.some(x => String(x.id) === sid);
    const itemTitle = escapeHtmlAttr(entry.item.name || '未命名項目');
    const itemAmt = formatItemCurrencyAmount(entry.item.currency, entry.item.amount);

    showActionConfirmModal({
        titleHtml: `<i class="fas fa-undo text-success me-2"></i>確認單筆還原`,
        descHtml: `確定要從本機保險箱還原「<b>${itemTitle}</b>」（${escapeHtmlAttr(entry.item.dayLabel)} · ${itemAmt}）嗎？${existsInLedger ? '<div class="app-callout is-warning is-compact mt-2"><span class="app-callout-icon"><i class="fas fa-exclamation"></i></span><div class="app-callout-body"><b>注意：</b>目前主帳本已有同 ID 紀錄，還原將會覆蓋該筆內容。</div></div>' : '<div class="app-callout is-compact mt-2"><span class="app-callout-icon"><i class="fas fa-plus"></i></span><div class="app-callout-body">此筆紀錄將重新加入目前主帳本。</div></div>'}`,
        buttons: [
            {
                variant: 'success',
                label: '<i class="fas fa-check me-1"></i> 確定還原此筆紀錄',
                onClick: () => {
                    const op = getCurrentOperatorName(entry.item?.payer);
                    const records = getExpenses();
                    const idx = records.findIndex(x => String(x.id) === sid);
                    const curItem = idx >= 0 ? records[idx] : null;
                    const restored = { ...entry.item, id: sid, createdBy: entry.item?.createdBy || entry.item?.payer || op, updatedBy: op, updatedAt: new Date().toISOString() };
                    if (restored.detachedFromCloud === true || curItem?.detachedFromCloud === true) {
                        restored.detachedFromCloud = true;
                        restored.cloudSynced = false;
                        delete restored.cloudId;
                    }
                    idx >= 0 ? (records[idx] = restored) : records.unshift(restored);
                    entry.deletedInLocal = false; map.set(sid, entry);
                    localStorage.setItem(SK.vaultItems, JSON.stringify(Array.from(map.values())));
                    unmarkExpensesDeleted([sid]); setLocalClearedState(false); setRestoredGuardState(true);
                    if (restored.detachedFromCloud === true) {
                        clearPendingEditedIds([sid]);
                        localStorage.setItem(SK.expenses, JSON.stringify(records));
                    } else {
                        markExpensesEdited([sid]);
                        saveExpenses(records, { touchedIds: new Set([sid]) });
                    }
                    updateCalculations(false); renderLocalVaultUI();
                    showCopyToast(`<i class="fas fa-undo text-success me-1"></i> 已還原「${restored.name}」`);
                }
            },
            { variant: 'secondary', label: '取消' }
        ]
    });
}

function applyRestoredLedgerState(nextRecords, touchedIds, sourceType) {
    const prevAutoSync = isCloudAutoSyncEnabled();
    unmarkExpensesDeleted(touchedIds);
    clearPendingEditedIds(touchedIds);
    clearOfflinePendingState();
    setLocalClearedState(false);
    setRestoredGuardState(sourceType === 'vault');
    setImportedHoldState(sourceType === 'import');
    setSyncHeldUntilAction(true);
    localStorage.setItem(SK.gasAutoSync, 'false');
    localStorage.setItem(SK.expenses, JSON.stringify(nextRecords));
    syncAutoSyncControlsUI();
    updateCalculations(false);
    return prevAutoSync ? '，並已暫停自動同步（恢復後需有異動才同步）' : '（恢復同步後將進入待觸發狀態）';
}

function restoreFromLocalVault() {
    const entries = Array.from(getLocalVaultMap().values()).filter(e => !e.deletedInLocal && e.item);
    if (!entries.length) return alert('本機保險箱沒有可救回的正常留底項目。');
    const curRecords = getExpenses();

    const executeVaultRestore = (mode) => {
        const nowIso = new Date().toISOString();
        const curById = new Map(curRecords.map(i => [String(i.id), i]));
        let next = [];
        if (mode === 'overwrite') {
            if (curRecords.length > 0) {
                appendLocalOpLog('snapshot', { id: 'ALL', name: `覆蓋前自動留底 (${curRecords.length} 筆)` });
            }
            const oldIds = curRecords.map(x => String(x.id));
            const vaultIds = new Set(entries.map(e => String(e.id)));
            const removedIds = oldIds.filter(id => !vaultIds.has(id));
            if (removedIds.length) markExpensesDeleted(removedIds, nowIso);
            next = entries.map(e => {
                const eid = String(e.item.id);
                const prevCur = curById.get(eid) || curById.get(String(e.id));
                const it = { ...e.item, id: eid, updatedAt: nowIso };
                if (it.detachedFromCloud === true || prevCur?.detachedFromCloud === true) {
                    it.detachedFromCloud = true;
                    it.cloudSynced = false;
                    delete it.cloudId;
                }
                return it;
            });
        } else {
            const byId = new Map(curRecords.map(i => [String(i.id), i]));
            entries.forEach(e => {
                const eid = String(e.item.id);
                const prevCur = curById.get(eid) || curById.get(String(e.id));
                const it = { ...e.item, id: eid, updatedAt: nowIso };
                if (it.detachedFromCloud === true || prevCur?.detachedFromCloud === true) {
                    it.detachedFromCloud = true;
                    it.cloudSynced = false;
                    delete it.cloudId;
                }
                byId.set(String(e.id), it);
            });
            next = Array.from(byId.values());
        }
        const syncNote = applyRestoredLedgerState(next, entries.map(e => String(e.id)), 'vault');
        renderLocalVaultUI();
        const label = mode === 'overwrite' ? '完整覆蓋' : '合併復原';
        showCopyToast(`<i class="fas fa-life-ring text-success me-1"></i> 已從保險箱${label}（目前共 ${next.length} 筆）${syncNote}`, 3200);
    };

    showActionConfirmModal({
        titleHtml: `<i class="fas fa-life-ring text-success me-2"></i>本機保險箱還原方式`,
        descHtml: `保險箱內共有 <b>${entries.length}</b> 筆留底紀錄，目前主帳本有 <b>${curRecords.length}</b> 筆紀錄。<br>請選擇還原方式並確認執行：`,
        buttons: [
            {
                variant: 'primary',
                label: '<i class="fas fa-code-branch me-1"></i> 合併復原（保留現有＋補回留底）',
                sublabel: '保留目前帳本既有紀錄，補回保險箱內的留底項目並更新同 ID 紀錄。',
                onClick: () => executeVaultRestore('merge')
            },
            {
                variant: 'outline-danger',
                label: '<i class="fas fa-sync-alt me-1"></i> 完整覆蓋（以保險箱留底取代帳本）',
                sublabel: '清空目前帳本所有紀錄，完全還原為保險箱內的留底狀態。',
                onClick: () => executeVaultRestore('overwrite')
            },
            { variant: 'secondary', label: '取消' }
        ]
    });
}

   function clearAllLocalVaultItems() {
    showActionConfirmModal({
        titleHtml: `<i class="fas fa-trash-alt text-danger me-2"></i>確認清空本機保險箱`,
        descHtml: `確定要<b>永久清空</b>所有本機保險箱留底項目與操作日誌嗎？<br><span class="text-muted">（此操作不會刪除目前的主帳本開支紀錄，但清空後將無法透過保險箱單筆還原。）</span>`,
        buttons: [
            {
                variant: 'danger',
                label: '<i class="fas fa-trash-alt me-1"></i> 確定永久清空保險箱',
                onClick: () => {
                    localStorage.removeItem(SK.vaultItems); localStorage.removeItem(SK.vaultLogs); localStorage.removeItem(SK.vaultMeta);
                    renderLocalVaultUI();
                    showCopyToast(`<i class="fas fa-check-circle text-success me-1"></i> 已清空本機保險箱`);
                }
            },
            { variant: 'secondary', label: '取消' }
        ]
    });
}

function exportLocalVaultJson() {
    downloadJsonFile({ type: 'local_vault_backup', tripId: TRIP_CONFIG.tripId, exportedAt: new Date().toISOString(), vaultItems: Array.from(getLocalVaultMap().values()), logs: getLocalOpLogs() }, `${TRIP_CONFIG.exportFilePrefix}-vault`);
}

function syncDataSuiteHeaderSummary() {
    const el = document.getElementById('suiteHeaderLastBackup');
    if (!el) return;
    const meta = getLocalVaultMeta(), iso = meta.lastSnapshotAt || meta.lastUpdatedAt;
    const timeStr = iso ? new Date(iso).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }) : '尚未備份';
    el.innerHTML = `<i class="far fa-clock" style="color: var(--teal);"></i><span>上次留底：${timeStr}</span>`;
}

function renderLocalVaultUI() {
    const entries = Array.from(getLocalVaultMap().values()).sort((a, b) => Date.parse(b.savedAt || 0) - Date.parse(a.savedAt || 0));
    const logs = getLocalOpLogs();
    let bytes = 0;
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); bytes += (k.length + (localStorage.getItem(k) || '').length) * 2; }
    const mb = (bytes / (1024 * 1024)).toFixed(2);

    const cBadge = document.getElementById('localVaultCountBadge');
    if (cBadge) cBadge.textContent = `${entries.length} / ${MAX_VAULT_ITEMS}`;
    const sBadge = document.getElementById('localVaultStorageBadge');
    if (sBadge) sBadge.textContent = `Local ${mb} MB / 5 MB`;
    const meta = getLocalVaultMeta();
    const lastIso = meta.lastUpdatedAt || meta.lastSnapshotAt || entries[0]?.savedAt || logs[0]?.timestamp || '';
    const lastEl = document.getElementById('localVaultLastUpdatedText');
    if (lastEl) {
        if (lastIso && !isNaN(Date.parse(lastIso))) {
            const dt = new Date(lastIso);
            const datePart = `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')}`;
            const timePart = dt.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
            lastEl.innerHTML = `<i class="far fa-clock text-success me-1"></i>最後更新：<b>${datePart} ${timePart}</b>`;
        } else {
            lastEl.textContent = '尚無本機操作留底';
        }
    }
    const ic = document.getElementById('vaultItemsTabCount'); if (ic) ic.textContent = entries.length;
    const lc = document.getElementById('vaultLogsTabCount'); if (lc) lc.textContent = logs.length;
    syncDataSuiteHeaderSummary();

    const itemsBox = document.getElementById('vaultSubView-items');
    if (itemsBox) {
        itemsBox.innerHTML = entries.length ? entries.map(e => {
            const actorTag = e.deletedInLocal && e.deletedBy
                ? ` · 由 ${escapeHtmlAttr(e.deletedBy)} 刪除`
                : (e.lastActor ? ` · 操作者: ${escapeHtmlAttr(e.lastActor)}` : '');
            const diffHtml = e.lastDiffSummary
                ? `<div class="vault-diff-box"><i class="fas fa-history me-1 text-primary"></i>最近變更：${escapeHtmlAttr(e.lastDiffSummary)}</div>`
                : '';
            return `
            <div class="vault-item-row ${e.deletedInLocal ? 'is-deleted' : ''}">
                <div style="min-width:0;flex:1;">
                    <div class="vault-item-title fw-bold text-truncate"><span class="vault-origin-badge ${e.deletedInLocal ? 'vault-origin-deleted' : 'vault-origin-created'}">${e.deletedInLocal ? '已刪' : '留底'}</span>${escapeHtmlAttr(e.item?.name)}</div>
                    <div class="text-muted" style="font-size:0.74rem;">${escapeHtmlAttr(e.item?.dayLabel)} · ${escapeHtmlAttr(e.item?.payer)} · ${formatItemCurrencyAmount(e.item?.currency, e.item?.amount)}${actorTag}</div>
                    ${diffHtml}
                </div>
                <button type="button" class="btn btn-outline-success btn-sm py-0 px-2" style="font-size:0.74rem;" onclick="restoreSingleItemFromVault('${escapeHtmlAttr(e.id)}')">還原</button>
            </div>`;
        }).join('') : `<div class="text-center text-muted small py-3">尚無本機留底資料</div>`;
    }
    const logsBox = document.getElementById('vaultSubView-logs');
    if (logsBox) {
        logsBox.innerHTML = logs.length ? logs.map(l => {
            const actorBadge = l.actor ? `<span class="badge bg-primary-subtle text-primary-emphasis border me-1" style="font-size:0.66rem;">${escapeHtmlAttr(l.actor)}</span>` : '';
            const diffLine = l.diffSummary
                ? `<div class="vault-diff-box">${escapeHtmlAttr(l.diffSummary)}</div>`
                : '';
            return `
            <div class="vault-item-row">
                <div style="min-width:0;flex:1;">
                    <div class="fw-bold text-truncate"><span class="vault-origin-badge vault-origin-edited">${escapeHtmlAttr(l.action)}</span>${actorBadge}${escapeHtmlAttr(l.itemName)}</div>
                    <div class="text-muted" style="font-size:0.72rem;">${new Date(l.timestamp).toLocaleTimeString('zh-TW', { hour12: false })} ${escapeHtmlAttr(l.detail)}</div>
                    ${diffLine}
                </div>
            </div>`;
        }).join('') : `<div class="text-center text-muted small py-3">尚無操作日誌</div>`;
    }
}

