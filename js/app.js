/* ============================================================
   APP.JS — On Point Home Services
   Main application: router, all views, all logic, all handlers
   Version: 2026-04-27-DEBUG-v2
   ============================================================ */
console.log('[APP.JS] 🔧 Version: 2026-04-27-DEBUG-v2 loaded');

const App = (() => {

  // ══════════════════════════════════════════════════════════
  // STATE
  // ══════════════════════════════════════════════════════════

  let _state = {
    currentView:    'dashboard',
    previousView:   null,
    currentStep:    1,
    currentJobId:   null,   // job detail view
    calendarDate:   new Date(),
    calendarTechFilter: '',  // filter calendar by tech
    jobFilter:      'open',
    jobSearch:      '',
    jobFilterTech:    (function(){try{return localStorage.getItem('op_jobFilterTech') || '';}catch(_){return '';}})(),
    jobFilterSource:  (function(){try{return localStorage.getItem('op_jobFilterSource') || '';}catch(_){return '';}})(),
    parsedLead:     null,
    newJobDraft:    {},
    selectedPayMethod: 'cash',
    photoViewerJobId: null,
    photoViewerIdx:  0,
    closeJobId:      null,
    confirmCallback: null,
  };

  let _initialized = false;
  let _jobsChannel = null;
  let _settingsChannel = null;
  let _profilesChannel = null;
  let _firstSetupInProgress = false;
  let _lastInvite = { name: '', phone: '', setupLink: '', loginEmail: '' };
  let _jobsViewMode = localStorage.getItem('op_jobs_view') || 'list'; // 'list' | 'kanban'
  let _ptr = { startY: 0, pulling: false };
  const _statusChangingJobs = new Set(); // debounce rapid status taps

  // Disable a button, run an async fn, re-enable when done
  function _withLoading(btnId, asyncFn) {
    const btn = document.getElementById(btnId);
    if (btn && btn.disabled) return Promise.resolve(); // already in flight
    const orig = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Saving\u2026'; }
    return Promise.resolve().then(() => asyncFn()).finally(() => {
      if (btn) { btn.disabled = false; btn.textContent = orig; }
    });
  }

  // ══════════════════════════════════════════════════════════
  // INIT
  // ══════════════════════════════════════════════════════════

  // Called by boot once Auth confirms a valid session
  function _removeAppShell() {
    document.getElementById('app-shell')?.remove();
  }

  // Force service worker to check for updates
  function _checkServiceWorkerUpdate() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration().then(reg => {
        if (reg) {
          console.log('[App] Checking for service worker updates...');
          reg.update();
        }
      });

      // Listen for service worker update messages
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data.type === 'SW_UPDATED') {
          console.log('[App] Service worker updated to version:', event.data.version);
          console.log('[App] Reloading to apply updates...');
          window.location.reload();
        }
      });
    }
  }

  async function _onAuthenticated() {
    if (_initialized) return;
    _initialized = true;

    // Force service worker update check
    _checkServiceWorkerUpdate();

    // Show app immediately from localStorage cache — do NOT await DB.init() first
    LoginScreen.hide();
    _removeAppShell();

    // Set header avatar / name / role
    _updateHeaderUser();
    _updatePushBanner();

    // Show/hide nav + header items based on role
    _applyRoleUI();

    // Init dark mode from saved preference
    _initDarkMode();

    // Init header date
    _updateHeaderDate();
    setInterval(_updateHeaderDate, 60_000);

    // Init pull-to-refresh
    _initPullToRefresh();

    // Live phone formatter on any input[type=tel].
    // Supports US 10-digit, US +1 (11), and international (up to 15 digits per E.164).
    document.addEventListener('input', (e) => {
      const t = e.target;
      if (!t || t.type !== 'tel') return;
      const raw = (t.value || '').replace(/\D/g, '').slice(0, 15);
      let out = '';
      if (raw.length === 0) {
        out = '';
      } else if (raw.length <= 10) {
        // US partial / full 10-digit
        if (raw.length > 6)      out = `(${raw.slice(0,3)}) ${raw.slice(3,6)}-${raw.slice(6)}`;
        else if (raw.length > 3) out = `(${raw.slice(0,3)}) ${raw.slice(3)}`;
        else                     out = `(${raw}`;
      } else if (raw.length === 11 && raw[0] === '1') {
        // US with leading 1 country code → strip and format
        const d = raw.slice(1);
        out = `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}`;
      } else {
        // International (>10 digits, non-US, or US with extension digits)
        out = `+${raw}`;
      }
      if (out !== t.value) t.value = out;
    });

    // Currency blur formatter on .currency-field inputs
    document.addEventListener('blur', (e) => {
      const t = e.target;
      if (!t || !t.classList || !t.classList.contains('currency-field')) return;
      const n = parseFloat(t.value);
      if (Number.isFinite(n)) t.value = n.toFixed(2);
    }, true);

    // Render immediately from localStorage cache so the app feels instant
    try { if (DB.purgeGhostJobs) DB.purgeGhostJobs(); } catch(e){}
    _loadSettingsForm();
    renderDashboard();
    renderJobList();
    _renderTechSelector();
    _populateSourceDropdown();
    _checkDraft();

    const today = new Date();
    const dateStr = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
    const dateField = document.getElementById('f-date');
    if (dateField && !dateField.value) dateField.value = dateStr;

    // Always land on dashboard after login
    navigate('dashboard');

    // Background sync - don't block UI
    DB.init().then(() => {
      console.log('[App] ✅ DB.init completed - refreshing UI with synced data');
      renderDashboard();
      renderJobList();
      _loadSettingsForm();
      _renderTechSelector();
      _populateSourceDropdown();

      // CRITICAL FIX: Refresh Balance dropdown after settings sync completes
      if (window.Balance && window.Balance.populateLeadSourceSelector) {
        console.log('[App] 🔄 Refreshing Balance dropdown after settings sync');
        Balance.populateLeadSourceSelector();
      }
    }).catch(e => {
      console.warn('DB.init error:', e.message);
      showToast('Connection error — showing cached data', 'warning');
    });

    // Background sync jobs - don't block
    DB.syncJobsFromRemote().then(() => {
      renderDashboard();
      renderJobList();
    }).catch(e => console.warn('Job sync error:', e));

    // Background init - don't block
    Notifications.init().catch(e => console.warn('Notifications error:', e));

    // Non-blocking inits
    if (window.PushSubscriptionEnforcer) {
      setTimeout(() => PushSubscriptionEnforcer.init(), 2000);
    }

    Reminders.init();

    if (window.Balance) {
      Balance.init();
    }

    if (window.RealtimeManager) {
      RealtimeManager.init();
    }

    if (window.OfflineQueue) {
      OfflineQueue.init().catch(e => console.warn('OfflineQueue error:', e));
    }

    // Subscribe to live job changes from other sessions
    _jobsChannel = DB.subscribeToJobs(
      (newJob) => {
        // Only play sound if the job was NOT created/closed by current user
        const currentUser = Auth.getUser();
        const isOwnAction = currentUser && (
          newJob.created_by === currentUser.id ||
          newJob.closed_by === currentUser.id
        );

        if (!isOwnAction) {
          _playNotificationSound();

          // Show in-app notification when app is in foreground
          // iOS suppresses system notifications when PWA is active, so show banner instead
          if (document.visibilityState === 'visible') {
            console.log('[Foreground Notification] Job:', newJob);
            console.log('[Foreground Notification] Customer:', newJob.customerName, 'Job ID:', newJob.jobId);
            showToast(`New Job: ${newJob.customerName || 'Unidentified'} - #${newJob.jobId}`, 'info', 5000);
          }
        }

        renderDashboard();
        renderJobList();
        if (_jobsViewMode === 'kanban' && _state.currentView === 'jobs') renderKanban();
        if (_state.currentView === 'balance') renderReportsDashboard();
      },
      () => { renderDashboard(); renderJobList(); if (_jobsViewMode === 'kanban' && _state.currentView === 'jobs') renderKanban(); if (_state.currentView === 'job-detail') openJobDetail(_state.currentJobId); if (_state.currentView === 'balance') renderReportsDashboard(); },
      (deletedJobId) => {
        renderDashboard();
        renderJobList();
        if (_jobsViewMode === 'kanban' && _state.currentView === 'jobs') renderKanban();
        if (_state.currentView === 'job-detail' && _state.currentJobId === deletedJobId) {
          navigate('jobs');
        }
      },
      (status) => _updateRealtimeStatus(status)
    );

    // Subscribe to settings/profile changes from other devices
    _settingsChannel = DB.subscribeToSettings(() => {
      _renderTechSelector();
      _populateSourceDropdown();
      if (_state.currentView === 'settings') _loadSettingsForm();
    });
    _profilesChannel = DB.subscribeToProfiles(async (payload) => {
      // Check if the changed profile is the current user
      const currentUser = Auth.getUser();
      const changedUserId = payload?.new?.id || payload?.old?.id;

      if (currentUser && changedUserId === currentUser.id) {
        console.log('[App] Current user profile changed, refreshing permissions...');
        await Auth.refreshCurrentUserProfile();

        // Re-apply role-based UI
        _applyRoleUI();

        // Show toast to notify user
        showToast('Your permissions have been updated', 'info');

        // Re-render current view to reflect new permissions
        try { if (_state.currentView === 'dashboard') renderDashboard(); else if (_state.currentView === 'jobs') renderJobList(); } catch(e){}
        if (_state.currentView === 'jobs') renderJobList();
      }

      // Always refresh UI elements that depend on profiles
      _renderTechSelector();
      _populateSourceDropdown();
      if (_state.currentView === 'settings') _loadSettingsForm();
    });

    // Notifications are already subscribed in Notifications module - don't duplicate

    // Auto-sync Google Sheets on load if URL configured
    const settings = DB.getSettings();
    if (settings.appsScriptUrl) setTimeout(() => {
      SyncManager.syncAll().then(r => {
        // A dead Sheets link used to fail silently while every job showed "synced".
        if (r && !r.success && r.error && !/already in progress/i.test(r.error)) showToast('Google Sheets sync is NOT working: ' + r.error, 'warning', 12000);
      }).catch(() => {});
    }, 3000);

    // Background polling every 30 s — realtime can silently miss events for some users
    // (e.g. dispatcher RLS edge cases), so polling stays the source of truth.
    setInterval(async () => {
      try {
        await DB.syncJobsFromRemote();
        renderDashboard();
        renderJobList();
        if (_jobsViewMode === 'kanban' && _state.currentView === 'jobs') renderKanban();
      } catch (e) {
        console.warn('Background sync error:', e.message);
      }
    }, 30000);

  }

  function _updateHeaderUser() {
    const user = Auth.getUser();
    if (!user) return;

    const initials = _initials(user.name);
    const avatarSpan = document.getElementById('user-avatar-initials');
    if (avatarSpan) avatarSpan.textContent = initials;
    const avatarBtn = document.getElementById('btn-user');
    if (avatarBtn) avatarBtn.style.background = user.color || 'var(--color-primary)';

    const nameEl = document.getElementById('user-menu-name');
    if (nameEl) nameEl.textContent = user.name;

    const roleEl = document.getElementById('user-menu-role');
    if (roleEl) roleEl.textContent = user.role;
  }

  function _applyRoleUI() {
    // Hide "New Job" button from tech/contractor users (they don't create jobs)
    document.querySelectorAll('.nav-add').forEach(el => {
      el.classList.toggle('hidden', Auth.isTechOrContractor());
    });

    // Hide Google Sheets sync button from tech/contractor (admin + dispatcher only)
    const syncBtn = document.getElementById('btn-sync');
    if (syncBtn) syncBtn.classList.toggle('hidden', !Auth.isAdminOrDisp());

    // Reports — admin only
    const moreBalance = document.getElementById('more-balance');
    if (moreBalance) moreBalance.classList.toggle('hidden', !Auth.isAdmin());

    // Show Settings to admin and dispatcher (for notification settings)
    const isAdmin = Auth.isAdmin();
    const canAccessSettings = Auth.isAdminOrDisp();
    const settingsNav = document.querySelector('.nav-item[data-view="settings"]');
    if (settingsNav) settingsNav.classList.toggle('hidden', !canAccessSettings);

    const settingsMenu = document.getElementById('nav-settings');
    if (settingsMenu) settingsMenu.classList.toggle('hidden', !canAccessSettings);
  }

  let _realtimeConnected = false;
  function _updateRealtimeStatus(status) {
    _realtimeConnected = (status === 'SUBSCRIBED');
    const indicator = document.getElementById('realtime-status');
    if (!indicator) return;

    if (status === 'SUBSCRIBED') {
      indicator.style.background = '#10b981'; // Green
      indicator.title = 'Live updates active';
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      indicator.style.background = '#f59e0b'; // Orange
      indicator.title = 'Reconnecting...';
    } else if (status === 'CLOSED') {
      indicator.style.background = '#ef4444'; // Red
      indicator.title = 'Disconnected';
    }
  }

  function _playNotificationSound() {
    try {
      // Get user's selected notification sound (default: tritone)
      const sound = localStorage.getItem('notif-sound') || 'tritone';
      if (sound !== 'none' && sound !== 'silent' && window.NotificationSounds) {
        window.NotificationSounds.play(sound);
      }
    } catch (e) {
      console.warn('Could not play notification sound:', e);
    }
  }

  // Track outside-click handlers so toggling closed always removes them too.
  // Without this, every open-then-toggle-closed leaks a listener that still fires on every body click.
  let _userMenuCloseHandler = null;
  let _moreMenuCloseHandler = null;

  function toggleUserMenu() {
    const menu = document.getElementById('user-menu');
    if (!menu) return;
    const isOpen = !menu.classList.contains('hidden');
    if (_userMenuCloseHandler) {
      document.removeEventListener('click', _userMenuCloseHandler);
      _userMenuCloseHandler = null;
    }
    if (isOpen) {
      menu.classList.add('hidden');
    } else {
      menu.classList.remove('hidden');
      setTimeout(() => {
        _userMenuCloseHandler = (e) => {
          if (!menu.contains(e.target)) {
            menu.classList.add('hidden');
            document.removeEventListener('click', _userMenuCloseHandler);
            _userMenuCloseHandler = null;
          }
        };
        document.addEventListener('click', _userMenuCloseHandler);
      }, 10);
    }
  }

  function toggleMoreMenu(event) {
    event?.stopPropagation();
    const menu = document.getElementById('more-menu');
    if (!menu) return;
    const isOpen = !menu.classList.contains('hidden');
    if (_moreMenuCloseHandler) {
      document.removeEventListener('click', _moreMenuCloseHandler);
      _moreMenuCloseHandler = null;
    }
    if (isOpen) {
      menu.classList.add('hidden');
    } else {
      menu.classList.remove('hidden');
      setTimeout(() => {
        _moreMenuCloseHandler = (e) => {
          if (!menu.contains(e.target)) {
            menu.classList.add('hidden');
            document.removeEventListener('click', _moreMenuCloseHandler);
            _moreMenuCloseHandler = null;
          }
        };
        document.addEventListener('click', _moreMenuCloseHandler);
      }, 10);
    }
  }

  function hideMoreMenu() {
    const menu = document.getElementById('more-menu');
    if (menu) menu.classList.add('hidden');
    if (_moreMenuCloseHandler) {
      document.removeEventListener('click', _moreMenuCloseHandler);
      _moreMenuCloseHandler = null;
    }
  }

  function closeUserMenu() {
    const menu = document.getElementById('user-menu');
    if (menu) menu.classList.add('hidden');
    if (_userMenuCloseHandler) {
      document.removeEventListener('click', _userMenuCloseHandler);
      _userMenuCloseHandler = null;
    }
  }

  async function logout() {
    _initialized = false;
    Reminders.destroy();
    Notifications.destroy();
    if (_jobsChannel)     { SupabaseClient.removeChannel(_jobsChannel);     _jobsChannel = null; }
    if (_settingsChannel) { SupabaseClient.removeChannel(_settingsChannel); _settingsChannel = null; }
    if (_profilesChannel) { SupabaseClient.removeChannel(_profilesChannel); _profilesChannel = null; }
    await Auth.logout();
    LoginScreen.show();
  }

  // ══════════════════════════════════════════════════════════
  // NAVIGATION / ROUTER
  // ══════════════════════════════════════════════════════════

  const VIEW_TITLES = {
    'dashboard':  'Dashboard',
    'jobs':       'All Jobs',
    'new-job':    'New Job',
    'calendar':   'Schedule',
    'balance':    'Reports',
    'settings':   'Settings',
    'job-detail': 'Job Detail',
    'pointy':     'Pointy',
  };

  function navigate(viewName, opts = {}) {
    // Panic reset: dismiss anything that might be intercepting taps
    hideMoreMenu();
    closeUserMenu();
    document.body.style.overflow = '';

    // Ignore 'more' view (it's just a menu toggle, not a real view)
    if (viewName === 'more') return;

    // Role guard: only admins and dispatchers can access the new-job view
    if (viewName === 'new-job' && !Auth.canCreateJobs()) {
      showToast('Only admins and dispatchers can create jobs', 'error');
      return;
    }

    // Role guard: only admins can access Reports/Balance
    if (viewName === 'balance' && !Auth.isAdmin()) {
      showToast('Reports are admin-only', 'error');
      navigate('dashboard');
      return;
    }

    // Role guard: only admins and dispatchers can access settings
    // Dispatcher sees only notification settings, admin sees everything
    if (viewName === 'settings' && !Auth.isAdminOrDisp()) {
      showToast('You do not have permission to access Settings', 'error');
      navigate('dashboard');
      return;
    }

    // Handle special options
    if (opts && opts.filter) {
      _state.jobFilter = opts.filter;
      setJobFilter(opts.filter, null);
    }

    // Re-entering the SAME view (realtime refresh re-opens job-detail on every
    // save) must not overwrite previousView — that made goBack() a no-op.
    if (_state.currentView !== viewName) _state.previousView = _state.currentView;
    _state.currentView  = viewName;

    // Reset users list fetch flag when leaving settings
    if (_state.previousView === 'settings' && viewName !== 'settings') {
      _usersListFetchInProgress = false;
    }

    // Hide all views
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));

    // Show target view
    const viewEl = document.getElementById(`view-${viewName}`);
    if (!viewEl) { console.error('View not found:', viewName); return; }
    viewEl.classList.add('active');
    // Initialize notification settings UI if settings view
    if (viewName === 'settings' && typeof NotificationSettings !== 'undefined') {
      setTimeout(() => NotificationSettings.showInSettings(), 100);
    }

    // Update header
    const titleEl = document.getElementById('header-title');
    if (titleEl) titleEl.textContent = VIEW_TITLES[viewName] || '';

    // Show/hide back button
    const backBtn = document.getElementById('btn-back');
    const brandEl = document.getElementById('header-brand');
    const isSubView = viewName === 'job-detail';
    backBtn.classList.toggle('hidden', !isSubView);
    brandEl.classList.toggle('hidden', isSubView);

    // Update bottom nav
    document.querySelectorAll('.nav-item').forEach(n => {
      n.classList.toggle('active', n.dataset.view === viewName);
    });

    // Sync view toggle button state when entering jobs view
    if (viewName === 'jobs') {
      const toggleEl = document.getElementById('btn-toggle-view');
      if (toggleEl) {
        toggleEl.innerHTML = _jobsViewMode === 'kanban'
          ? '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="1" width="5" height="14" rx="1"/><rect x="10" y="1" width="5" height="14" rx="1"/></svg>'
          : '&#9776;';
      }
    }

    // On-enter actions per view
    if (viewName === 'dashboard')  renderDashboard();
    if (viewName === 'jobs') {
      // Populate filter dropdowns
      _populateJobFilters();
      // Restore saved view mode
      const listEl  = document.getElementById('jobs-list-container');
      const boardEl = document.getElementById('jobs-kanban-board');
      if (_jobsViewMode === 'kanban') {
        if (listEl)  listEl.classList.add('hidden');
        if (boardEl) boardEl.classList.remove('hidden');
        renderKanban();
      } else {
        if (listEl)  listEl.classList.remove('hidden');
        if (boardEl) boardEl.classList.add('hidden');
        renderJobList();
      }
    }
    if (viewName === 'calendar')   renderCalendar();
    if (viewName === 'settings')   { _loadSettingsForm(); _syncThemeToggleUI(document.documentElement.getAttribute('data-theme') || 'light'); }
    if (viewName === 'new-job')    _initNewJobView().catch(e => console.error('[NEW JOB] Init error:', e));
    if (viewName === 'balance')    renderReportsDashboard();

    // Scroll to top
    if (viewEl) viewEl.scrollTop = 0;
  }

  function goBack() {
    const prev = _state.previousView || 'dashboard';
    navigate(prev);
  }

  // ══════════════════════════════════════════════════════════
  // DASHBOARD
  // ══════════════════════════════════════════════════════════

  // ════════════════════════════════════════════════════════════════
  // FINANCIAL SAFETY: single source of truth for any money figure.
  // Always recompute splits from raw inputs via PayoutEngine.
  // NEVER read job.techPayout / job.ownerPayout / job.contractorFee for display
  // — those are legacy fields that may have been written by an older formula.
  // ════════════════════════════════════════════════════════════════
  function _jobCalc(job) {
    if (!job) return null;
    const settings = DB.getSettings();
    return PayoutEngine.calculate({
      jobTotal:       job.jobTotal      || 0,
      partsCost:      job.partsCost     || 0,
      techPercent:    job.techPercent   || 0,
      contractorPct:  job.contractorPct || 0,
      taxOption:      job.taxOption     || 'none',
      isSelfAssigned: job.isSelfAssigned || false,
      taxRateNY:      settings.taxRateNY || 8.875,
      taxRateNJ:      settings.taxRateNJ || 6.625,
    });
  }

  function renderDashboard() {
    const jobs = DB.getJobs();
    const today = _todayStr();
    const weekStart = _thisWeekSundayStr(); // Sunday to Sunday

    const paidOnly = j => j.status === 'paid';
    const todayJobs  = jobs.filter(j => j.scheduledDate === today);
    const weekJobs   = jobs.filter(j => j.scheduledDate >= weekStart);

    // For revenue, filter by paidAt date (when job was actually paid)
    const paidToday = jobs.filter(j => j.status === 'paid' && j.paidAt && j.paidAt.slice(0, 10) === today);
    const paidWeek = jobs.filter(j => j.status === 'paid' && j.paidAt && j.paidAt.slice(0, 10) >= weekStart);

    // Only admin sees revenue section
    const revSection = document.getElementById('revenue-section');
    if (revSection) revSection.classList.toggle('hidden', !Auth.isAdmin());

    if (Auth.canSeeFinancials()) {
      // Admin: show owner revenue (ownerPayout + selfBonus for self-assigned).
      // Always recompute via PayoutEngine — never trust stored splits.
      const toOwnerRev = arr => arr.reduce((s, j) => {
        const c = _jobCalc(j);
        const ownerCut  = c ? c.ownerPayout : 0;
        const selfBonus = (j.isSelfAssigned === true || j.isSelfAssigned === 'true')
          ? (c ? c.techPayout : 0) : 0;
        return s + ownerCut + selfBonus;
      }, 0);
      _setText('rev-day-amount', _fmt(toOwnerRev(paidToday)));
      _setText('rev-week-amount',  _fmt(toOwnerRev(paidWeek)));
    }

    _setText('rev-day-count', `${paidToday.length} paid job${paidToday.length !== 1 ? 's' : ''}`);
    _setText('rev-week-count',  `${paidWeek.length} paid job${paidWeek.length !== 1 ? 's' : ''}`);

    // Status counts — 3-bucket model, see _statusBucket()
    const counts = { open:0, estimate:0, closed:0, lost:0 };
    jobs.forEach(j => { counts[_statusBucket(j.status)]++; });
    _setText('count-open',   counts.open);
    _setText('count-estimate', counts.estimate);
    _setText('count-closed', counts.closed);
    _setText('count-lost',   counts.lost);

    // Tech performance (admin/dispatcher only)
    if (Auth.canSeeFinancials()) _renderTechPerformance(jobs);

    // Role-specific dashboard sections
    if (Auth.isTechOrContractor()) {
      _renderTechTodaySection(jobs);
    } else if (Auth.isAdminOrDisp() && !Auth.canSeeFinancials() /* dispatcher */) {
      _renderDispatcherSection(jobs);
    } else if (Auth.isAdmin()) {
      _renderDispatcherSection(jobs); // admins also see urgent queue
    }

    // Recent jobs (last 8) — hide for tech (they have their own section)
    const recentEl = document.getElementById('recent-jobs-list');
    const recentWrap = document.getElementById('recent-jobs-wrap');
    if (Auth.isTechOrContractor()) {
      if (recentWrap) recentWrap.classList.add('hidden');
    } else {
      if (recentWrap) recentWrap.classList.remove('hidden');
      _state._conflictSet = _buildConflictSet();
      // Home shows only active/upcoming jobs — hide paid and lost
      const recent = jobs.filter(j => j.status !== 'paid' && j.status !== 'lost').slice(0, 3);
      if (recent.length === 0) {
        recentEl.innerHTML = `<div class="empty-state">
          <div class="empty-icon">&#128295;</div>
          <div class="empty-title">No jobs yet</div>
          <div class="empty-sub">Tap + to add your first job</div>
        </div>`;
      } else {
        recentEl.innerHTML = recent.map(j => _jobCardHTML(j)).join('');
      }
    }
  }

  function _renderTechTodaySection(allJobs) {
    const container = document.getElementById('tech-today-section');
    if (!container) return;
    const user = Auth.getUser();
    const today = _todayStr();
    const myJobs = allJobs.filter(j => j.assignedTechId === user?.id);
    const todayJobs = myJobs.filter(j =>
      j.scheduledDate === today && !['paid', 'closed'].includes(j.status)
    );
    const thisWeekPaid = myJobs.filter(j =>
      j.status === 'paid' && j.scheduledDate >= _daysAgoStr(6)
    );
    const weekEarnings = thisWeekPaid.reduce((s, j) => { const c = _jobCalc(j); return s + (c ? c.techPayout : 0); }, 0);

    const jobCards = todayJobs.length > 0
      ? todayJobs.map(j => {
          const statusLbl = { new:'New', scheduled:'Sched', in_progress:'Active', follow_up:'Follow-Up', lost:'Lost' }[j.status] || j.status;
          const statusCls = { new:'sb-new', scheduled:'sb-scheduled', in_progress:'sb-inprogress', follow_up:'sb-follow_up', lost:'sb-lost' }[j.status] || 'sb-new';
          return `<div class="tech-today-card" onclick="App.openJobDetail('${j.jobId}')">
            <div class="ttc-left">
              <div class="ttc-time">${j.scheduledTime ? _formatTime(j.scheduledTime) : 'TBD'}</div>
              <div class="ttc-name">${_esc(j.customerName || 'Unknown')}</div>
              <div class="ttc-addr">${_esc(j.address || '')}${j.city ? ', ' + _esc(j.city) : ''}</div>
            </div>
            <div class="ttc-right">
              <span class="status-badge ${statusCls}">${statusLbl}</span>
              ${j.status !== 'in_progress'
                ? `<button class="btn btn-sm btn-primary ttc-btn" onclick="event.stopPropagation();App.setJobStatus('${j.jobId}','in_progress')">Start</button>`
                : `<button class="btn btn-sm btn-success ttc-btn" onclick="event.stopPropagation();App.openJobDetail('${j.jobId}')">Close</button>`}
            </div>
          </div>`;
        }).join('')
      : '<div class="empty-state-sm">No jobs scheduled for today ✓</div>';

    container.innerHTML = `
      <div class="dash-role-card">
        <div class="dash-role-header">Today's Jobs
          <span class="dash-role-badge">${todayJobs.length}</span>
        </div>
        <div class="tech-today-list">${jobCards}</div>
      </div>
      <div class="revenue-grid" style="margin-top:12px">
        <div class="revenue-card revenue-card-static">
          <div class="rev-label">This Week Earnings</div>
          <div class="rev-amount" style="color:var(--color-success)">${_fmt(weekEarnings)}</div>
          <div class="rev-count">${thisWeekPaid.length} paid job${thisWeekPaid.length !== 1 ? 's' : ''}</div>
        </div>
        <div class="revenue-card revenue-card-static">
          <div class="rev-label">My Total Jobs</div>
          <div class="rev-amount">${myJobs.length}</div>
          <div class="rev-count">all time</div>
        </div>
      </div>`;
    container.classList.remove('hidden');
  }

  // Home cockpit: what needs a decision TODAY, grouped, each row with its one-tap action.
  function _needsAttention(allJobs) {
    const today = _todayStr();
    const tomorrow = Pipeline.addDays(today, 1);
    const weekAgo = Pipeline.addDays(today, -7);
    const max = Pipeline.FOLLOW_UP_DAYS.length;
    const money = j => (parseFloat(j.estimatedTotal) ? '$' + Number(j.estimatedTotal).toFixed(0) + ' · ' : '');
    const tech = j => (j.assignedTechName ? ' · ' + _esc(j.assignedTechName) : '');
    const groups = [];
    const add = (key, title, rows) => { if (rows.length) groups.push({ key, title, rows }); };

    add('overdue', 'Not closed — date passed', allJobs.filter(j => Pipeline.isOverdue(j, today)).map(j => ({ job: j,
      why: _formatDate(j.scheduledDate) + tech(j),
      actions: [{ label: 'Close', cls: 'btn-success', fn: `App.showCloseJobModal('${j.jobId}')` }, { label: 'Lost', cls: 'btn-secondary', fn: `App.openLostSheet('${j.jobId}')` }] })));

    add('estimates', 'Estimate follow-ups due', allJobs.filter(j => Pipeline.followUpDue(j, today) && (j.followUpCount || 0) < max).map(j => ({ job: j,
      why: money(j) + 'reminder ' + ((j.followUpCount || 0) + 1) + ' of ' + max,
      actions: [{ label: 'Remind', cls: 'btn-primary', fn: `App.openMessageSheet('${j.jobId}','estimate')` }, { label: 'Won', cls: 'btn-success', fn: `App.winEstimate('${j.jobId}')` }, { label: 'Lost', cls: 'btn-secondary', fn: `App.openLostSheet('${j.jobId}')` }] })));

    add('decide', 'Estimates to decide — reminders done', allJobs.filter(j => j.status === 'follow_up' && (j.followUpCount || 0) >= max).map(j => ({ job: j,
      why: money(j) + j.followUpCount + ' reminders sent',
      actions: [{ label: 'Won', cls: 'btn-success', fn: `App.winEstimate('${j.jobId}')` }, { label: 'Lost', cls: 'btn-secondary', fn: `App.openLostSheet('${j.jobId}')` }] })));

    // Only jobs with nobody on them. A job that has a tech is handled (owner 12-01).
    add('dispatch', 'No technician yet', allJobs.filter(j => Pipeline.isOpen(j) && !Pipeline.hasTech(j) && !j.dispatchedAt && (j.scheduledDate === today || j.scheduledDate === tomorrow)).map(j => ({ job: j,
      why: (j.scheduledDate === today ? 'Today' : 'Tomorrow') + (j.scheduledTime ? ' · ' + _formatTime(j.scheduledTime) : ''),
      actions: [{ label: 'Dispatch', cls: 'btn-primary', fn: `App.openDispatchModal('${j.jobId}')` }] })));

    add('leads', 'New leads — not booked', allJobs.filter(j => j.status === 'new' && !j.scheduledDate).map(j => ({ job: j,
      why: _staleAge(j),
      actions: [{ label: 'Book', cls: 'btn-primary', fn: `App.showEditJobModal('${j.jobId}')` }, { label: 'Lost', cls: 'btn-secondary', fn: `App.openLostSheet('${j.jobId}')` }] })));

    add('review', 'Ask for a review', allJobs.filter(j => j.status === 'paid' && j.phone && !j.reviewRequestedAt && (j.paidAt || '').slice(0, 10) >= weekAgo).map(j => ({ job: j,
      why: 'Paid ' + _formatDate((j.paidAt || '').slice(0, 10)) + tech(j),
      actions: [{ label: 'Ask', cls: 'btn-primary', fn: `App.openMessageSheet('${j.jobId}','review')` }, { label: 'Skip', cls: 'btn-secondary', fn: `App.skipReview('${j.jobId}')` }] })));

    return groups;
  }
  function _staleAge(job) {
    const created = job.createdAt ? new Date(job.createdAt).getTime() : 0;
    if (!created) return 'New';
    const h = Math.floor((Date.now() - created) / 3600000);
    return h < 1 ? 'Just came in' : h < 24 ? `${h}h waiting` : `${Math.floor(h / 24)}d waiting`;
  }

  function _renderDispatcherSection(allJobs) {
    const container = document.getElementById('dispatcher-section');
    if (!container) return;

    const today = _todayStr();
    const todayJobs = allJobs.filter(j =>
      j.scheduledDate === today && ['scheduled', 'in_progress', 'new'].includes(j.status)
    );

    const groups = Auth.isAdminOrDisp() ? _needsAttention(allJobs) : [];
    const total = groups.reduce((s, g) => s + g.rows.length, 0);
    const urgentHTML = total
      ? groups.map(g => `
          <div class="na-group">
            <div class="na-group-title">${_esc(g.title)} <span class="na-count">${g.rows.length}</span></div>
            ${g.rows.slice(0, 5).map(r => `
              <div class="urgent-job-row na-row" onclick="App.openJobDetail('${r.job.jobId}')">
                <div class="urgent-info">
                  <div class="urgent-name">${_esc(r.job.customerName || 'Unknown')}</div>
                  <div class="urgent-addr">${_esc([r.job.city, r.job.state].filter(Boolean).join(', ') || r.job.address || '')}${r.why ? ' · <span class="na-why">' + r.why + '</span>' : ''}</div>
                </div>
                <div class="na-actions">${r.actions.map(a => `<button class="btn btn-sm ${a.cls}" onclick="event.stopPropagation();${a.fn}">${_esc(a.label)}</button>`).join('')}</div>
              </div>`).join('')}
            ${g.rows.length > 5 ? `<div class="na-more">+${g.rows.length - 5} more in Jobs</div>` : ''}
          </div>`).join('')
      : '<div class="empty-state-sm" style="color:var(--color-success)">✓ Nothing waiting on you</div>';

    container.innerHTML = `
      <div class="dash-role-card" style="${total > 0 ? 'border-color:rgba(239,68,68,0.3)' : ''}">
        <div class="dash-role-header">
          Needs Attention
          ${total > 0 ? `<span class="dash-role-badge" style="background:rgba(239,68,68,0.15);color:var(--color-error)">${total}</span>` : ''}
        </div>
        ${urgentHTML}
      </div>
      <div class="dash-role-card" style="margin-top:12px">
        <div class="dash-role-header">
          Today's Schedule
          <span class="dash-role-badge">${todayJobs.length}</span>
        </div>
        ${todayJobs.length > 0
          ? todayJobs.slice(0, 5).map(j => {
              const tech = j.assignedTechId ? DB.getSettings().technicians.find(t => t.id === j.assignedTechId) : null;
              return `<div class="urgent-job-row" onclick="App.openJobDetail('${j.jobId}')">
                ${tech ? `<div class="urgent-dot" style="background:${tech.color||'#64748B'}"></div>` : '<div class="urgent-dot"></div>'}
                <div class="urgent-info">
                  <div class="urgent-name">${_esc(j.customerName || 'Unknown')}</div>
                  <div class="urgent-addr">${j.scheduledTime ? _formatTime(j.scheduledTime) + ' · ' : ''}${_esc(j.address || '')}${j.city ? ', ' + _esc(j.city) : ''}</div>
                </div>
                <span class="status-badge ${{ new:'sb-new', scheduled:'sb-scheduled', in_progress:'sb-inprogress' }[j.status]||'sb-new'}" style="font-size:10px">${{ new:'New', scheduled:'Sched', in_progress:'Active' }[j.status]||j.status}</span>
              </div>`;
            }).join('')
          : '<div class="empty-state-sm">No jobs today</div>'}
        ${todayJobs.length > 5 ? `<button class="btn-link" style="width:100%;text-align:center" onclick="App.navigate('calendar')">View all ${todayJobs.length} →</button>` : ''}
      </div>`;
    container.classList.remove('hidden');
  }

  function _renderTechPerformance(jobs) {
    const settings  = DB.getSettings();
    const techs     = settings.technicians;
    const container = document.getElementById('tech-performance-list');

    if (!techs || techs.length === 0) {
      container.innerHTML = '<div class="empty-state-sm">Add technicians in Settings</div>';
      return;
    }

    const stats = techs.map(tech => {
      const techJobs = jobs.filter(j => j.assignedTechId === tech.id);
      const paidJobs = techJobs.filter(j => j.status === 'paid');
      const totalPayout = paidJobs.reduce((s, j) => { const c = _jobCalc(j); return s + (c ? c.techPayout : 0); }, 0);
      const avgPayout   = paidJobs.length > 0 ? totalPayout / paidJobs.length : 0;
      const estVsActual = techJobs.filter(j => j.estimatedTotal && j.jobTotal)
        .map(j => ({ est: parseFloat(j.estimatedTotal), actual: parseFloat(j.jobTotal) }));
  async function showDispatcherPermissions(userId) {
    if (!Auth.isAdmin()) return;
    const modal = document.getElementById('dispatcher-permissions-modal');
    if (!modal) return;

    document.getElementById('dp-user-id').value = userId;

    // Get current user's permissions
    const { data: profile } = await SupabaseClient
      .from('profiles')
      .select('allowed_lead_sources')
      .eq('id', userId)
      .single();

    const allowed = profile?.allowed_lead_sources || [];

    // Get all lead sources + always include "Direct" (owner's leads)
    const settings = DB.getSettings();
    const leadSources = settings.leadSources || [];

    const list = document.getElementById('dp-lead-sources-list');
    // First add "Direct" option (stored as "my_lead" in database)
    let html = `
      <label class="checkbox-label" style="padding:12px;margin:4px 0;background:var(--color-surface-2);border-radius:8px">
        <input type="checkbox" value="my_lead" ${allowed.includes('my_lead') ? 'checked' : ''}>
        <span>Direct</span>
      </label>
    `;
    // Then add all other lead sources
    html += leadSources.map(ls => `
      <label class="checkbox-label" style="padding:12px;margin:4px 0;background:var(--color-surface-2);border-radius:8px">
        <input type="checkbox" value="${_esc(ls.name)}" ${allowed.includes(ls.name) ? 'checked' : ''}>
        <span>${_esc(ls.name)}</span>
      </label>
    `).join('');
    list.innerHTML = html;

    modal.classList.remove('hidden');
  }

  async function saveDispatcherPermissions() {
    if (!Auth.isAdmin()) return;
    const userId = document.getElementById('dp-user-id')?.value;
    if (!userId) return;

    const checkboxes = document.querySelectorAll('#dp-lead-sources-list input[type="checkbox"]:checked');
    const allowedSources = Array.from(checkboxes).map(cb => cb.value);

    try {
      await SupabaseClient
        .from('profiles')
        .update({
          allowed_lead_sources: allowedSources,
          assigned_lead_source: allowedSources.length > 0 ? allowedSources[0] : null
        })
        .eq('id', userId);

      showToast('Permissions updated', 'success');
      closeModal();
      _renderAdminUsersSection();
    } catch (e) {
      showToast('Failed to update permissions: ' + (e.message || 'unknown error'), 'error');
    }
  }


      return { tech, techJobs, paidJobs, totalPayout, avgPayout, estVsActual };
    });

    container.innerHTML = stats.map(s => `
      <div class="tech-perf-card" onclick="App.navigate('jobs',{filter:'all'})">
        <div class="tech-perf-avatar" style="background:${s.tech.color || '#3B82F6'}">
          ${_initials(s.tech.name)}
        </div>
        <div class="tech-perf-info">
          <div class="tech-perf-name">${_esc(s.tech.name)}${s.tech.isOwner?' ★':''}</div>
          <div class="tech-perf-sub">${s.techJobs.length} jobs · avg $${s.avgPayout.toFixed(0)}/job</div>
        </div>
        <div class="tech-perf-stats">
          <div class="tech-perf-payout">${_fmt(s.totalPayout)}</div>
          <div class="tech-perf-jobs">${s.paidJobs.length} paid</div>
        </div>
      </div>
    `).join('');
  }

  // ══════════════════════════════════════════════════════════
  // JOB LIST
  // ══════════════════════════════════════════════════════════

  // Collapsed 3-bucket status model for display/filtering. The underlying
  // job.status column is untouched (still new/scheduled/in_progress/follow_up/
  // closed/paid/lost) — this only decides which bucket a status renders into.
  // 'paid' folds into 'closed' for display; Balance and the job-detail Paid/
  // Close button still read the real paidAt-driven distinction unchanged.
  function _statusBucket(status) {
    if (status === 'lost') return 'lost';
    if (status === 'closed' || status === 'paid') return 'closed';
    if (status === 'follow_up') return 'estimate';
    return 'open'; // new, scheduled, in_progress
  }

  function _updateChipCounts() {
    const all = DB.getJobs();
    const counts = { open: 0, estimate: 0, closed: 0, lost: 0 };
    all.forEach(j => { counts[_statusBucket(j.status)]++; });
    document.querySelectorAll('.chip-count').forEach(el => {
      const k = el.dataset.count;
      if (counts[k] !== undefined) el.textContent = counts[k] > 0 ? `(${counts[k]})` : '';
    });
  }

  function _updateHeaderDate() {
    const el = document.getElementById('header-date');
    if (!el) return;
    const d = new Date();
    el.textContent = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function renderJobList() {
    _updateChipCounts();
    const container = document.getElementById('jobs-list-container');
    let jobs = DB.searchJobs(_state.jobSearch);

    // Apply status filter — bucketed (open/closed/lost), see _statusBucket()
    if (_state.jobFilter && _state.jobFilter !== 'all') {
      jobs = jobs.filter(j => _statusBucket(j.status) === _state.jobFilter);
    }

    // Apply tech filter
    if (_state.jobFilterTech) {
      jobs = jobs.filter(j => j.assignedTechId === _state.jobFilterTech);
    }

    // Apply lead source filter
    if (_state.jobFilterSource) {
      jobs = jobs.filter(j => j.source === _state.jobFilterSource);
    }

    if (jobs.length === 0) {
      const isInitialLoad = DB.getJobs().length === 0 && !_state.jobSearch;
      container.innerHTML = isInitialLoad ? `
        <div class="sk-card sk"></div>
        <div class="sk-card sk"></div>
        <div class="sk-card sk"></div>
      ` : `<div class="empty-state">
        <div class="empty-icon">&#128269;</div>
        <div class="empty-title">No jobs found</div>
        <div class="empty-sub">${_state.jobSearch ? 'Try a different search' : 'No jobs with this status'}</div>
      </div>`;
      return;
    }

    // Sort: newest first
    jobs = jobs.sort((a, b) => {
      const da = a.scheduledDate || a.createdAt || '';
      const db = b.scheduledDate || b.createdAt || '';
      return db.localeCompare(da);
    });

    _state._conflictSet = _buildConflictSet();
    _renderDispatcherSourcesBanner();
    container.innerHTML = jobs.map(j => _jobCardHTML(j)).join('');
    const strip = document.getElementById('board-funnel');
    if (strip && _jobsViewMode !== 'kanban') strip.classList.add('hidden');

    // If kanban view is also open, keep it in sync
    if (_jobsViewMode === 'kanban' && _state.currentView === 'jobs') renderKanban();
  }

  function setJobFilter(filter, btn) {
    _state.jobFilter = filter;

    // Update chip states
    document.querySelectorAll('.chip').forEach(c => {
      c.classList.toggle('active', c.dataset.filter === filter);
    });

    if (_state.currentView === 'jobs') renderJobList();
  }

  function filterJobs() {
    _state.jobSearch = document.getElementById('job-search')?.value || '';
    _state.jobFilterTech = document.getElementById('job-filter-tech')?.value || '';
    _state.jobFilterSource = document.getElementById('job-filter-source')?.value || '';
    try {
      localStorage.setItem('op_jobFilterTech', _state.jobFilterTech);
      localStorage.setItem('op_jobFilterSource', _state.jobFilterSource);
    } catch (_) {}
    renderJobList();
  }

  function _renderDispatcherSourcesBanner() {
    const banner = document.getElementById('dispatcher-sources-banner');
    if (!banner) return;
    if (!Auth.isDispatcher()) { banner.classList.add('hidden'); return; }
    const user = Auth.getUser();
    const allowed = Array.isArray(user?.allowedLeadSources) ? user.allowedLeadSources : [];
    if (allowed.length === 0) { banner.classList.add('hidden'); return; }
    banner.innerHTML = `<span class="db-label">Showing:</span> ${allowed.map(s => `<span class="db-chip">${_esc(s)}</span>`).join('')}`;
    banner.classList.remove('hidden');
  }

  function _populateJobFilters() {
    const settings = DB.getSettings();
    const techSelect = document.getElementById('job-filter-tech');
    const sourceSelect = document.getElementById('job-filter-source');

    if (!techSelect || !sourceSelect) return;

    // Populate tech filter
    const currentTech = _state.jobFilterTech || '';
    techSelect.innerHTML = '<option value="">Tech</option>' +
      (settings.technicians || []).map(t =>
        `<option value="${t.id}" ${t.id === currentTech ? 'selected' : ''}>${t.name}</option>`
      ).join('');

    // Populate lead source filter — only sources visible to current user
    const currentSource = _state.jobFilterSource || '';
    const user = Auth.getUser();
    let visibleSources = settings.leadSources || [];
    if (Auth.isDispatcher() && Array.isArray(user?.allowedLeadSources) && user.allowedLeadSources.length > 0) {
      visibleSources = visibleSources.filter(s => user.allowedLeadSources.includes(s.name));
    }
    sourceSelect.innerHTML = '<option value="">Source</option>' +
      visibleSources.map(s =>
        `<option value="${s.name}" ${s.name === currentSource ? 'selected' : ''}>${s.name}</option>`
      ).join('');

    // Hide source filter entirely if dispatcher has 0 or 1 allowed source
    if (Auth.isDispatcher() && visibleSources.length <= 1) {
      sourceSelect.classList.add('hidden');
    } else {
      sourceSelect.classList.remove('hidden');
    }
  }

  // ══════════════════════════════════════════════════════════
  // JOB CARD HTML
  // ══════════════════════════════════════════════════════════

  // Hash a string to a stable HSL color (avatar tint).
  function _stringToColor(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) hash = ((hash << 5) - hash) + str.charCodeAt(i);
    const h = Math.abs(hash) % 360;
    return `hsl(${h}, 60%, 50%)`;
  }

  // Stale lead badge — only for status=new. Orange after 4h, red after 24h.
  function _staleLeadBadge(job) {
    if (job.status !== 'new') return '';
    const created = job.createdAt ? new Date(job.createdAt).getTime() : 0;
    if (!created) return '';
    const ageMs = Date.now() - created;
    const hours = Math.floor(ageMs / 3600000);
    if (hours < 4) return '';
    const cls = hours >= 24 ? 'jc-stale-red' : 'jc-stale-orange';
    const label = hours >= 24 ? `&#9888; ${Math.floor(hours/24)}d old` : `&#9888; ${hours}h old`;
    return `<span class="job-card-stale ${cls}">${label}</span>`;
  }

  // Build a set of (techId|date|hour) keys with multiple jobs — for cross-screen conflict badges.
  function _buildConflictSet() {
    const map = {};
    DB.getJobs().forEach(j => {
      if (!j.assignedTechId || !j.scheduledDate || !j.scheduledTime) return;
      if (j.status === 'paid' || j.status === 'lost' || j.status === 'closed') return;
      const start = parseInt((j.scheduledTime || '').split(/[-:]/)[0], 10);
      if (!Number.isFinite(start)) return;
      const key = `${j.assignedTechId}|${j.scheduledDate}|${start}`;
      map[key] = (map[key] || 0) + 1;
    });
    const conflicts = new Set();
    Object.entries(map).forEach(([k, count]) => { if (count > 1) conflicts.add(k); });
    return conflicts;
  }

  function _jobConflictBadge(job, conflictSet) {
    if (!conflictSet || !job.assignedTechId || !job.scheduledDate || !job.scheduledTime) return '';
    const start = parseInt((job.scheduledTime || '').split(/[-:]/)[0], 10);
    if (!Number.isFinite(start)) return '';
    const key = `${job.assignedTechId}|${job.scheduledDate}|${start}`;
    return conflictSet.has(key) ? '<span class="job-card-conflict">&#9888; Conflict</span>' : '';
  }

  function _jobCardHTML(job) {
    const settings = DB.getSettings();
    const statusClass = {
      new: 'jc-new', scheduled: 'jc-scheduled',
      in_progress: 'jc-inprogress', closed: 'jc-closed', paid: 'jc-paid',
      follow_up: 'jc-follow_up', lost: 'jc-lost',
    }[job.status] || 'jc-new';

    const badgeClass = {
      new: 'sb-new', scheduled: 'sb-scheduled',
      in_progress: 'sb-inprogress', closed: 'sb-closed', paid: 'sb-paid',
      follow_up: 'sb-follow_up', lost: 'sb-lost',
    }[job.status] || 'sb-new';

    const statusLabel = {
      new: 'New', scheduled: 'Scheduled',
      in_progress: 'In Progress', closed: 'Closed', paid: 'Paid',
      follow_up: 'Follow-Up', lost: 'Lost',
    }[job.status] || job.status;

    const followUpBadge = job.status === 'follow_up'
      ? `<span class="follow-up-badge">&#9888; Follow-Up</span>`
      : '';

    const tech = job.assignedTechId ? settings.technicians.find(t => t.id === job.assignedTechId) : null;
    const techColor = tech?.color || '#64748B';

    // Tech users don't see job total (company margin hidden)
    const total = parseFloat(job.jobTotal) || parseFloat(job.estimatedTotal) || 0;
    const totalStr = Auth.canSeeFinancials() && total > 0 ? _fmt(total) : '—';

    const dateStr = job.scheduledDate ? _formatDate(job.scheduledDate) : '';
    const timeStr = job.scheduledTime ? _formatTime(job.scheduledTime) : '';
    const dateTimeStr = [dateStr, timeStr].filter(Boolean).join(' · ');

    const returningBadge = job.isRecurringCustomer
      ? `<span class="returning-badge">&#128260; Returning</span>`
      : '';

    const phoneHref = job.phone ? `tel:${job.phone.replace(/\D/g,'')}` : '#';
    const callBtn = job.phone
      ? `<a class="call-btn" href="${phoneHref}" onclick="event.stopPropagation()" title="Call ${_esc(job.customerName)}">&#128222;</a>`
      : '';

    const waBtn = Auth.isAdminOrDisp()
      ? `<button class="wa-btn" onclick="event.stopPropagation();App.openDispatchModal('${job.jobId}')" title="Dispatch to Tech">&#128172;</button>`
      : '';

    // Summary preview: description first, fall back to notes, then closingDetails
    const summaryRaw = (job.description || job.notes || job.closingDetails || '').trim();
    const summary = summaryRaw ? _esc(summaryRaw.replace(/\s+/g, ' ').slice(0, 140)) + (summaryRaw.length > 140 ? '…' : '') : '';

    const initial = (job.customerName || '?').trim().charAt(0).toUpperCase();
    const avatarColor = _stringToColor(job.customerName || job.phone || job.jobId || 'x');

    return `<div class="job-card ${statusClass}" onclick="App.openJobDetail('${job.jobId}')">
      <div class="job-card-inner">
        <div class="job-card-top">
          <div class="job-card-name"><span class="customer-avatar" style="background:${avatarColor}">${_esc(initial)}</span>${_esc(job.customerName || 'Unknown Customer')}</div>
          <div class="job-card-right">
            <div class="job-card-total">${totalStr}</div>
            <span class="status-badge ${badgeClass}">${statusLabel}</span>
          </div>
        </div>
        <div class="job-card-mid">
          ${job.jobType ? `<span class="job-card-type">${_esc(Pipeline.typeName(job.jobType, settings))}</span>` : ''}
          <span class="job-card-address">${_esc(job.address || '')}${job.city ? ', '+_esc(job.city) : ''}</span>
          <span class="job-card-date">${dateTimeStr}</span>
        </div>
        ${summary ? `<div class="job-card-summary">${summary}</div>` : ''}
        <div class="job-card-bottom">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            ${tech ? `<span class="job-card-tech"><span class="tech-dot" style="background:${techColor}"></span>${_esc(tech.name)}</span>` : ''}
            ${returningBadge}
            ${followUpBadge}
            ${job.createdByName && Auth.isAdmin() ? `<span class="job-card-creator">+ ${_esc(job.createdByName)}</span>` : ''}
            ${_staleLeadBadge(job)}
            ${_jobConflictBadge(job, _state._conflictSet)}
            ${Pipeline.isOverdue(job, _todayStr()) ? '<span class="job-card-stale jc-stale-red">&#9888; Overdue</span>' : ''}
            ${job.status === 'lost' && job.lostReason ? `<span class="job-card-lostreason">${_esc(Pipeline.reasonName(job.lostReason, settings))}</span>` : ''}
          </div>
          <div class="job-card-actions">
            ${callBtn}
            ${waBtn}
          </div>
        </div>
      </div>
    </div>`;
  }

  // ══════════════════════════════════════════════════════════
  // NEW JOB FLOW
  // ══════════════════════════════════════════════════════════

  async function _initNewJobView() {
    console.log('[NEW JOB] Initializing new job view...');

    // CRITICAL: Force settings sync before showing the form
    // This ensures lead sources are loaded before populating dropdown
    console.log('[NEW JOB] Force syncing settings from database...');

    // Add loading state to dropdown
    const chNew = document.getElementById('f-channel');
    if (chNew) chNew.innerHTML = _channelOpts('');   // fresh form starts empty
    const sourceEl = document.getElementById('f-source');
    if (sourceEl) {
      sourceEl.innerHTML = '<option>Loading...</option>';
      sourceEl.disabled = true;
    }

    try {
      await DB.syncSettingsFromRemote();
      console.log('[NEW JOB] ✓ Settings sync complete');

      // VERIFY settings actually loaded - retry up to 5 times
      let retries = 0;
      let settings = DB.getSettings();
      while ((!settings.leadSources || settings.leadSources.length === 0) && retries < 5) {
        console.log('[NEW JOB] Settings not loaded yet, retrying...', retries + 1);
        await new Promise(resolve => setTimeout(resolve, 500)); // Wait 500ms
        await DB.syncSettingsFromRemote();
        settings = DB.getSettings();
        retries++;
      }

      if (settings.leadSources && settings.leadSources.length > 0) {
        console.log('[NEW JOB] ✓ Settings verified - leadSources loaded:', settings.leadSources.length);
      } else {
        console.error('[NEW JOB] ⚠️ WARNING: Settings sync completed but NO leadSources loaded!');
      }
    } catch (e) {
      console.error('[NEW JOB] Settings sync failed:', e);
    }

    _state.currentStep = 1;
    _state.newJobDraft = {};
    _state.parsedLead  = null;

    _updateStepIndicator(1);

    // Show step 1, hide others
    for (let i = 1; i <= 4; i++) {
      const el = document.getElementById(`step-${i}`);
      if (el) el.classList.toggle('active', i === 1);
    }

    // Reset textarea
    const textarea = document.getElementById('raw-lead-input');
    if (textarea) textarea.value = '';

    // Reset form fields for new job
    ['f-name','f-phone','f-address','f-city','f-zip','f-description','f-notes',
     'f-tech-pct','f-parts-est','f-contractor','f-contractor-pct'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });

    // Reset tech selection
    document.querySelectorAll('.tech-btn').forEach(b => b.classList.remove('selected'));
    const techHidden = document.getElementById('f-tech-id');
    if (techHidden) techHidden.value = '';

    // Reset source (sourceEl already declared at top of function)
    if (sourceEl) {
      if (Auth.isContractor()) {
        // Contractors: auto-set to their assigned lead source and lock the field
        const user = Auth.getUser();
        const assignedLeadSource = user?.assignedLeadSource;
        if (assignedLeadSource) {
          // Find the lead source ID by name
          const settings = DB.getSettings();
          const leadSource = (settings.leadSources || []).find(ls => ls.name === assignedLeadSource);
          sourceEl.value = leadSource?.id || 'my_lead';
          sourceEl.disabled = true;
        }
      } else {
        // Admin/dispatcher: editable
        sourceEl.value = 'my_lead';
        sourceEl.disabled = false;
      }
      onSourceChange();
    }

    // Reset payment method
    document.querySelectorAll('.pay-btn').forEach(b => b.classList.toggle('active', b.dataset.method === 'cash'));
    _state.selectedPayMethod = 'cash';

    // Set today as default date
    const dateField = document.getElementById('f-date');
    if (dateField) {
      const t = new Date();
      dateField.value = `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,'0')}-${String(t.getDate()).padStart(2,'0')}`;
    }

    // Pre-select state from configured default
    const stateField = document.getElementById('f-state');
    if (stateField) {
      const defState = DB.getSettings().defaultState || 'NY';
      stateField.value = defState;
    }

    // Check for saved draft
    _checkDraft();

    // Repopulate source dropdown in case settings changed
    _populateSourceDropdown();
    _renderTechSelector();
    _renderTypeChips('');
  }

  function goToStep(stepNum) {
    // Validate current step before advancing
    if (stepNum > _state.currentStep) {
      const valid = _validateStep(_state.currentStep);
      if (!valid) return;
    }

    const oldEl = document.getElementById(`step-${_state.currentStep}`);
    const newEl = document.getElementById(`step-${stepNum}`);

    if (oldEl) oldEl.classList.remove('active');
    if (newEl) newEl.classList.add('active');

    _state.currentStep = stepNum;
    _updateStepIndicator(stepNum);

    // (no step 3/4 — merged into step 2)

    // Auto-save draft
    _autosaveDraft();
  }

  function _validateStep(step) {
    if (step === 2) {
      const nameEl  = document.getElementById('f-name');
      const phoneEl = document.getElementById('f-phone');
      const name  = nameEl?.value?.trim();
      const phone = phoneEl?.value?.trim();
      const _highlight = (el) => {
        if (!el) return;
        el.style.borderColor = 'var(--color-error)';
        el.focus();
        setTimeout(() => el.style.borderColor = '', 2500);
      };
      if (!name)  { _highlight(nameEl);  showToast('Customer name is required', 'warning'); return false; }
      if (!phone) { _highlight(phoneEl); showToast('Phone number is required', 'warning');  return false; }
    }
    return true;
  }

  function _updateStepIndicator(active) {
    document.querySelectorAll('.step-dot').forEach((dot, i) => {
      const step = i + 1;
      dot.classList.remove('active', 'done');
      if (step < active)       dot.classList.add('done');
      else if (step === active) dot.classList.add('active');
    });
    document.querySelectorAll('.step-line').forEach((line, i) => {
      line.classList.toggle('done', i + 1 < active);
    });
  }

  // ── PARSE LEAD ──────────────────────────────────────────

  async function parseLead() {
    const raw = document.getElementById('raw-lead-input')?.value?.trim();
    if (!raw) {
      showToast('Paste some lead text first', 'warning');
      return;
    }

    const btn = document.querySelector('[onclick="App.parseLead()"]');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '&#10024; Reading&hellip;'; }

    try {
      const session = await SupabaseClient.auth.getSession();
      const token = session?.data?.session?.access_token;
      if (!token) throw new Error('Please sign in again');

      const res = await fetch('/api/ai-parse-job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify({ text: raw })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.job) throw new Error(data.error || 'AI could not read that lead');

      const j = data.job;
      _state.newJobDraft.rawLead = raw;

      const set = (id, v) => { const el = document.getElementById(id); if (el && v != null && v !== '') el.value = v; };
      set('f-name',        j.customerName);
      set('f-phone',       j.phone ? (window.LeadParser ? LeadParser.formatPhone(j.phone) : j.phone) : '');
      set('f-address',     j.address);
      set('f-city',        j.city);
      set('f-zip',         j.zip);
      set('f-date',        j.scheduledDate);
      const _tw = _normTimeWindow(j.scheduledTime);
      set('f-time', _tw);
      if(_tw){ const _p=_tw.split('-'); const _ff=document.getElementById('f-time-from'), _tf=document.getElementById('f-time-to'); if(_ff)_ff.value=String(parseInt(_p[0],10)); if(_tf)_tf.value=String(parseInt(_p[1],10)); }
      set('f-description', j.description);
      _state.newJobDraft.jobType = Pipeline.guessType(j.description || '');
      _state.newJobDraft.jobTypeManual = false;
      _renderTypeChips(_state.newJobDraft.jobType);
      if (j.state) { const s = document.getElementById('f-state'); if (s) s.value = j.state; }

      try { checkReturningCustomer(); } catch (e) {}
      try { _suggestTechByZip(j.zip || ''); } catch (e) {}

      goToStep(2);
      showToast('✨ Read by AI — review & save', 'success');
    } catch (e) {
      showToast(e.message || 'AI could not read that lead', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = origHtml; }
    }
  }

  // ════════════════════════════════════════════════════════════════
  // REPORTS DASHBOARD — premium aggregates above existing Balance UI.
  // Read-only, computed from DB.getJobs(). Admin-only financials.
  // Does NOT touch Balance module logic.
  // ════════════════════════════════════════════════════════════════
  function renderReportsDashboard() {
    const el = document.getElementById('reports-dashboard');
    if (!el) return;
    if (!Auth.isAdmin()) { el.innerHTML = ''; return; }
    // The Reports module (js/reports.js) owns this block now: periods, KPIs, breakdowns,
    // drilldowns and exports. The quick-tiles code below is the fallback if it fails to load.
    if (window.Reports && typeof Reports.render === 'function') { try { Reports.render(el); return; } catch (e) { console.error('[Reports]', e); } }

    const allJobs = DB.getJobs();
    const settings = DB.getSettings();
    const sourceFilter = _state.reportsSourceFilter || '';
    const jobs = sourceFilter ? allJobs.filter(j => j.source === sourceFilter) : allJobs;
    const showFinancials = Auth.canSeeFinancials();
    const today = new Date(); today.setHours(0,0,0,0);
    const todayStr = today.toISOString().slice(0,10);
    const weekAgo = new Date(today); weekAgo.setDate(weekAgo.getDate()-7);
    const monthAgo = new Date(today); monthAgo.setDate(monthAgo.getDate()-30);

    function inRange(j, fromDate) {
      const d = j.paidAt || j.scheduledDate || j.createdAt || '';
      if (!d) return false;
      return new Date(d) >= fromDate;
    }

    // Tile metrics
    const paidAll = jobs.filter(j => j.status === 'paid');
    const todayPaid  = paidAll.filter(j => (j.paidAt || j.scheduledDate || '').startsWith(todayStr));
    const weekPaid   = paidAll.filter(j => inRange(j, weekAgo));
    const monthPaid  = paidAll.filter(j => inRange(j, monthAgo));

    const sum = (arr, fn) => arr.reduce((s, x) => s + (parseFloat(fn(x)) || 0), 0);
    const totalToday = sum(todayPaid, j => j.jobTotal);
    const totalWeek  = sum(weekPaid, j => j.jobTotal);
    const totalMonth = sum(monthPaid, j => j.jobTotal);
    const avgTicket  = monthPaid.length ? totalMonth / monthPaid.length : 0;

    // Pipeline counts (current state)
    const pipeline = {
      new:        jobs.filter(j => j.status === 'new').length,
      scheduled:  jobs.filter(j => j.status === 'scheduled').length,
      inProgress: jobs.filter(j => j.status === 'in_progress').length,
      followUp:   jobs.filter(j => j.status === 'follow_up').length,
      paid:       paidAll.length,
      lost:       jobs.filter(j => j.status === 'lost').length,
    };

    // Revenue by source (last 30d, paid only)
    const bySource = {};
    monthPaid.forEach(j => {
      const k = j.source || 'my_lead';
      bySource[k] = bySource[k] || { revenue: 0, count: 0 };
      bySource[k].revenue += parseFloat(j.jobTotal) || 0;
      bySource[k].count++;
    });
    const sourceRows = Object.entries(bySource)
      .sort((a, b) => b[1].revenue - a[1].revenue)
      .slice(0, 5);

    // Revenue by tech (last 30d, paid only)
    const byTech = {};
    monthPaid.forEach(j => {
      const k = j.assignedTechName || 'Unassigned';
      byTech[k] = byTech[k] || { revenue: 0, count: 0 };
      byTech[k].revenue += parseFloat(j.jobTotal) || 0;
      byTech[k].count++;
    });
    const techRows = Object.entries(byTech)
      .sort((a, b) => b[1].revenue - a[1].revenue)
      .slice(0, 5);

    // Conversion rate: paid / (paid + lost) over last 30d (added jobs)
    const convPaid = monthPaid.length;
    const convLost = jobs.filter(j => j.status === 'lost' && inRange(j, monthAgo)).length;
    const convRate = (convPaid + convLost) > 0 ? Math.round(convPaid / (convPaid + convLost) * 100) : 0;

    const fmt = n => '$' + (n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });

    const sourcesList = (settings.leadSources || []).map(s => s.name);

    el.innerHTML = `
      <div class="rd-source-filter" onclick="event.stopPropagation()">
        <label style="font-weight:700">Filter by company:</label>
        <select onchange="event.stopPropagation();App._reportsSetSource(this.value)" onclick="event.stopPropagation()" class="balance-select" style="margin-left:6px">
          <option value="">All Companies</option>
          ${sourcesList.map(s => `<option value="${_esc(s)}" ${sourceFilter === s ? 'selected' : ''}>${_esc(s)}</option>`).join('')}
        </select>
      </div>
      ${showFinancials ? `
        <div class="rd-tiles">
          <div class="rd-tile rd-tile-today" style="cursor:pointer" onclick="App.showReportJobs('all','All paid jobs','today')">
            <div class="rd-tile-label">Today</div>
            <div class="rd-tile-value">${fmt(totalToday)}</div>
            <div class="rd-tile-sub">${todayPaid.length} paid</div>
          </div>
          <div class="rd-tile rd-tile-week" style="cursor:pointer" onclick="App.showReportJobs('all','All paid jobs','7d')">
            <div class="rd-tile-label">7 days</div>
            <div class="rd-tile-value">${fmt(totalWeek)}</div>
            <div class="rd-tile-sub">${weekPaid.length} paid</div>
          </div>
          <div class="rd-tile rd-tile-month" style="cursor:pointer" onclick="App.showReportJobs('all','All paid jobs','30d')">
            <div class="rd-tile-label">30 days</div>
            <div class="rd-tile-value">${fmt(totalMonth)}</div>
            <div class="rd-tile-sub">${monthPaid.length} paid · avg ${fmt(avgTicket)}</div>
          </div>
          <div class="rd-tile rd-tile-conv">
            <div class="rd-tile-label">Conversion</div>
            <div class="rd-tile-value">${convRate}%</div>
            <div class="rd-tile-sub">${convPaid} won / ${convLost} lost</div>
          </div>
        </div>
      ` : ''}

      <div class="rd-pipeline">
        <div class="rd-pipeline-cell" onclick="App.navigate('jobs',{filter:'open'})"><b>${pipeline.new}</b><span>New</span></div>
        <div class="rd-pipeline-cell" onclick="App.navigate('jobs',{filter:'open'})"><b>${pipeline.scheduled}</b><span>Scheduled</span></div>
        <div class="rd-pipeline-cell" onclick="App.navigate('jobs',{filter:'open'})"><b>${pipeline.inProgress}</b><span>In Progress</span></div>
        <div class="rd-pipeline-cell" onclick="App.navigate('jobs',{filter:'open'})"><b>${pipeline.followUp}</b><span>Follow-Up</span></div>
        <div class="rd-pipeline-cell rd-cell-good" onclick="App.navigate('jobs',{filter:'closed'})"><b>${pipeline.paid}</b><span>Paid</span></div>
        <div class="rd-pipeline-cell rd-cell-bad" onclick="App.navigate('jobs',{filter:'lost'})"><b>${pipeline.lost}</b><span>Lost</span></div>
      </div>

      ${showFinancials && sourceRows.length ? `
        <div class="rd-list">
          <div class="rd-list-title">Revenue by source · last 30d <span style="font-weight:400;color:var(--color-text-muted);font-size:11px">(tap to see jobs)</span></div>
          ${sourceRows.map(([name, d]) => {
            const pct = totalMonth ? Math.round(d.revenue / totalMonth * 100) : 0;
            return `
              <div class="rd-list-row" style="cursor:pointer" onclick="App.showReportJobs('source','${_esc(name).replace(/'/g, "\\'")}','30d')">
                <div class="rd-list-row-name">${_esc(name)}</div>
                <div class="rd-list-row-bar"><div style="width:${pct}%"></div></div>
                <div class="rd-list-row-val">${fmt(d.revenue)}</div>
                <div class="rd-list-row-count">${d.count}</div>
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}

      ${showFinancials && techRows.length ? `
        <div class="rd-list">
          <div class="rd-list-title">Revenue by tech · last 30d <span style="font-weight:400;color:var(--color-text-muted);font-size:11px">(tap to see jobs)</span></div>
          ${techRows.map(([name, d]) => {
            const pct = totalMonth ? Math.round(d.revenue / totalMonth * 100) : 0;
            return `
              <div class="rd-list-row" style="cursor:pointer" onclick="App.showReportJobs('tech','${_esc(name).replace(/'/g, "\\'")}','30d')">
                <div class="rd-list-row-name">${_esc(name)}</div>
                <div class="rd-list-row-bar"><div style="width:${pct}%"></div></div>
                <div class="rd-list-row-val">${fmt(d.revenue)}</div>
                <div class="rd-list-row-count">${d.count}</div>
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}
    `;
  }

  // Show drilldown modal listing jobs that contributed to a Reports row.
  // dim = 'source' | 'tech' ; key = source name OR tech name ; period = 'today' | '7d' | '30d'
  function showReportJobs(dim, key, period) {
    const allJobs = DB.getJobs();
    const today = new Date(); today.setHours(0,0,0,0);
    let fromDate;
    if (period === 'today') fromDate = today;
    else if (period === '7d') { fromDate = new Date(today); fromDate.setDate(fromDate.getDate() - 7); }
    else { fromDate = new Date(today); fromDate.setDate(fromDate.getDate() - 30); }

    let matching = allJobs.filter(j => {
      if (j.status !== 'paid') return false;
      const d = j.paidAt || j.scheduledDate || j.createdAt || '';
      if (!d || new Date(d) < fromDate) return false;
      if (dim === 'all')    return true;
      if (dim === 'source') return j.source === key;
      if (dim === 'tech')   return (j.assignedTechName || 'Unassigned') === key;
      return false;
    }).sort((a, b) => {
      const da = new Date(a.paidAt || a.scheduledDate || a.createdAt || 0).getTime();
      const dbb = new Date(b.paidAt || b.scheduledDate || b.createdAt || 0).getTime();
      return dbb - da;
    });

    const titleEl = document.getElementById('customer-history-title');
    const periodLabel = period === 'today' ? 'today' : period === '7d' ? 'last 7 days' : 'last 30 days';
    if (titleEl) titleEl.textContent = `${key} · ${matching.length} job${matching.length !== 1 ? 's' : ''} · ${periodLabel}`;

    const body = document.getElementById('modal-customer-history-body');
    if (!body) return;

    if (matching.length === 0) {
      body.innerHTML = `<div class="empty-state"><div class="empty-icon">&#128202;</div><div class="empty-title">No jobs</div><div class="empty-sub">No paid jobs match this filter.</div></div>`;
      showModal('modal-customer-history');
      return;
    }

    const settings = DB.getSettings();
    let totalRevenue = 0, totalParts = 0, totalTechCut = 0, totalOwner = 0;
    matching.forEach(j => {
      const c = _jobCalc(j) || {};
      totalRevenue += parseFloat(j.jobTotal) || 0;
      totalParts   += parseFloat(j.partsCost) || 0;
      totalTechCut += c.techPayout || 0;
      totalOwner   += c.ownerPayout || 0;
    });
    const fmt = n => '$' + (n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });

    body.innerHTML = `
      <div style="background:rgba(99,102,241,0.08);border-radius:12px;padding:14px;margin-bottom:14px">
        <div style="display:flex;flex-wrap:wrap;gap:14px;font-size:12px;color:var(--color-text-muted)">
          <div><b style="color:var(--color-text);font-size:18px;display:block">${fmt(totalRevenue)}</b>Revenue</div>
          <div><b style="color:var(--color-text);font-size:18px;display:block">${fmt(totalRevenue - totalParts)}</b>After parts</div>
          <div><b style="color:var(--color-success);font-size:18px;display:block">${fmt(totalTechCut)}</b>Tech cut</div>
          <div><b style="color:var(--color-success);font-size:18px;display:block">${fmt(totalOwner)}</b>Owner cut</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;max-height:60vh;overflow-y:auto">
        ${matching.map(j => {
          const c = _jobCalc(j) || {};
          return `
            <div onclick="App.closeModal();App.openJobDetail('${j.jobId}')" style="background:var(--color-surface-raised);border-radius:10px;padding:12px;cursor:pointer;border-left:3px solid #22c55e">
              <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:700">
                <span>${_esc(j.customerName || 'Unknown')}</span>
                <span>${fmt(parseFloat(j.jobTotal) || 0)}</span>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--color-text-muted);margin-top:4px">
                <span>${(j.paidAt || j.scheduledDate || '').slice(0,10)} · ${_esc(j.assignedTechName || '—')}</span>
                <span>Tech: ${fmt(c.techPayout || 0)}</span>
              </div>
              ${j.description ? `<div style="font-size:12px;color:var(--color-text-muted);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${_esc(j.description)}</div>` : ''}
            </div>
          `;
        }).join('')}
      </div>
    `;
    showModal('modal-customer-history');
  }

  // Bulk add — paste multiple leads separated by `---` or 2+ blank lines.
  // Each chunk parsed via LeadParser, saved as status=new.
  async function bulkAddLeads() {
    if (!Auth.canCreateJobs()) {
      showToast('Only admins and dispatchers can create jobs', 'error');
      return;
    }
    const raw = document.getElementById('raw-lead-input')?.value?.trim();
    if (!raw) { showToast('Paste lead text first', 'warning'); return; }

    // Split on `---` line OR 2+ blank lines
    const chunks = raw
      .split(/\n\s*---+\s*\n|\n\s*\n\s*\n+/)
      .map(c => c.trim())
      .filter(c => c.length > 5);

    if (chunks.length < 2) {
      showToast('Need at least 2 leads — separate with --- or blank lines', 'warning');
      return;
    }

    if (!confirm(`Create ${chunks.length} jobs from pasted leads?`)) return;

    const settings = DB.getSettings();
    const defaultState = settings.defaultState || 'NY';
    let created = 0;
    let failed = 0;

    for (const chunk of chunks) {
      try {
        const p = LeadParser.parse(chunk);
        if (!p.customerName?.value && !p.phone?.value) { failed++; continue; }

        const job = {
          jobId:           DB.generateId(),
          status:          'new',
          createdBy:       Auth.getUser()?.id || null,
          createdByName:   Auth.getUser()?.name || '',
          customerName:    p.customerName?.value || 'Unknown',
          phone:           p.phone?.value ? LeadParser.formatPhone(p.phone.value) : '',
          address:         p.address?.value || '',
          city:            p.city?.value || '',
          state:           p.state?.value || defaultState,
          zip:             p.zip?.value || '',
          scheduledDate:   p.scheduledDate?.value || '',
          scheduledTime:   p.scheduledTime?.value || '',
          description:     p.description?.value || '',
          notes:           '',
          rawLead:         chunk,
          source:          'my_lead',
          contractorName:  '',
          contractorPct:   0,
          ownerPct:        100,
          assignedTechId:  null,
          assignedTechName:'',
          isSelfAssigned:  false,
          techPercent:     0,
          estimatedTotal:  0,
          jobTotal:        0,
          partsCost:       0,
          taxAmount:       0,
          techPayout:      0,
          ownerPayout:     0,
          contractorFee:   0,
          paymentMethod:   'cash',
          photos:          [],
          isRecurringCustomer: false,
          syncStatus:      'pending',
        };

        await DB.saveJob(job);
        created++;
      } catch (e) {
        console.warn('[BulkAdd] chunk failed:', e.message);
        failed++;
      }
    }

    document.getElementById('raw-lead-input').value = '';
    showToast(`Created ${created} job${created !== 1 ? 's' : ''}${failed ? `, ${failed} skipped` : ''}`, created > 0 ? 'success' : 'warning');
    if (created > 0) navigate('jobs');
  }

  function startBlankJob() {
    // Clear any parsed data and go directly to step 2
    _state.parsedLead = null;
    // Set today as default date
    const dateField = document.getElementById('f-date');
    if (dateField && !dateField.value) {
      const t = new Date();
      dateField.value = `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,'0')}-${String(t.getDate()).padStart(2,'0')}`;
    }
    // Clear conf badges
    ['conf-name','conf-phone','conf-address','conf-zip','conf-date','conf-time','conf-desc'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.textContent = ''; el.className = 'conf-badge'; }
    });
    goToStep(2);
  }

  function _fillField(id, fieldResult) {
    const el = document.getElementById(id);
    if (!el || !fieldResult) return;
    if (fieldResult.value !== undefined) {
      el.value = fieldResult.value;
    }
  }

  function _setConf(badgeId, fieldResult) {
    const el = document.getElementById(badgeId);
    if (!el || !fieldResult) return;
    if (!fieldResult.value) { el.textContent = ''; el.className = 'conf-badge'; return; }
    const cls = LeadParser.confidenceClass(fieldResult.confidence);
    const lbl = LeadParser.confidenceLabel(fieldResult.confidence);
    el.textContent = lbl;
    el.className = `conf-badge ${cls}`;
  }

  function checkReturningCustomer() {
    const phone = document.getElementById('f-phone')?.value || '';
    const result = DB.detectReturningCustomer(phone);
    const banner = document.getElementById('returning-banner');
    if (!banner) return;

    if (result && result.isReturning) {
      banner.innerHTML = `🔄 Returning customer — ${result.jobCount} previous job${result.jobCount > 1 ? 's' : ''} · <span style="text-decoration:underline;cursor:pointer">view history</span>`;
      banner.style.cursor = 'pointer';
      banner.onclick = () => showCustomerHistory(phone);
      banner.classList.remove('hidden');
      _state.newJobDraft.isRecurringCustomer = true;
    } else {
      banner.classList.add('hidden');
      banner.onclick = null;
      _state.newJobDraft.isRecurringCustomer = false;
    }
  }

  // Show all past jobs for a customer phone — admin/dispatcher view, click banner.
  function showCustomerHistory(phone) {
    if (!phone) return;
    const normalized = phone.replace(/\D/g, '');
    if (normalized.length < 7) return;
    const allJobs = DB.getJobs();
    const matches = allJobs.filter(j => j.phone && j.phone.replace(/\D/g, '') === normalized);
    if (matches.length === 0) {
      showToast('No history found', 'info');
      return;
    }
    const titleEl = document.getElementById('customer-history-title');
    const customer = matches[0].customerName || phone;
    if (titleEl) titleEl.textContent = `${customer} · ${matches.length} job${matches.length !== 1 ? 's' : ''}`;
    const body = document.getElementById('modal-customer-history-body');
    if (!body) return;

    const totalRevenue = matches.filter(j => j.status === 'paid').reduce((sum, j) => sum + (parseFloat(j.jobTotal) || 0), 0);
    const lastJob = matches[0];

    body.innerHTML = `
      <div style="background:rgba(99,102,241,0.08);border-radius:12px;padding:14px;margin-bottom:14px">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;color:var(--color-text-muted)">
          <div><strong style="color:var(--color-text);font-size:18px">${matches.length}</strong> total jobs</div>
          ${Auth.canSeeFinancials() ? `<div><strong style="color:var(--color-success);font-size:18px">$${totalRevenue.toFixed(0)}</strong> lifetime</div>` : ''}
        </div>
        <div style="margin-top:6px;font-size:12px;color:var(--color-text-muted)">Last seen: ${lastJob.scheduledDate || lastJob.createdAt?.slice(0,10) || '—'}</div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;max-height:50vh;overflow-y:auto">
        ${matches.map(j => `
          <div onclick="App.closeModal();App.openJobDetail('${j.jobId}')" style="background:var(--color-surface-raised);border-radius:10px;padding:12px;cursor:pointer;border-left:3px solid ${
            j.status === 'paid' ? '#22c55e' :
            j.status === 'lost' ? '#ef4444' :
            j.status === 'follow_up' ? '#f59e0b' : '#6366f1'
          }">
            <div style="display:flex;justify-content:space-between;font-size:13px">
              <strong>#${_esc(j.jobId)}</strong>
              <span style="text-transform:uppercase;font-size:11px;font-weight:700;letter-spacing:.5px">${j.status}</span>
            </div>
            <div style="font-size:14px;margin-top:4px">${_esc(j.description || j.notes || '—').slice(0,120)}</div>
            <div style="display:flex;justify-content:space-between;font-size:12px;margin-top:6px;color:var(--color-text-muted)">
              <span>${j.scheduledDate || j.createdAt?.slice(0,10) || ''}</span>
              ${Auth.canSeeFinancials() && j.jobTotal ? `<span>$${parseFloat(j.jobTotal).toFixed(0)}</span>` : ''}
            </div>
          </div>
        `).join('')}
      </div>
    `;
    showModal('modal-customer-history');
  }

  function onZipChange() {
    const zip = document.getElementById('f-zip')?.value || '';
    if (zip.length === 5) _suggestTechByZip(zip);
  }

  function _suggestTechByZip(zip) {
    if (!zip || zip.length < 5) return;
    const settings = DB.getSettings();
    const techs = settings.technicians;
    const suggestion = document.getElementById('zip-suggestion');
    if (!suggestion) return;

    const match = techs.find(t => t.zipCodes && t.zipCodes.includes(zip));
    if (match) {
      suggestion.textContent = `ZIP ${zip} matches ${match.name}'s service area`;
      suggestion.classList.remove('hidden');
      // Auto-select this tech
      _selectTech(match.id);
    } else {
      suggestion.classList.add('hidden');
    }
  }

  // ── TECH SELECTOR ─────────────────────────────────────

  function _renderTechSelector() {
    const container = document.getElementById('tech-selector');
    if (!container) return;
    const settings = DB.getSettings();
    const techs = settings.technicians;

    if (!techs || techs.length === 0) {
      container.innerHTML = '<div class="empty-state-sm">No technicians — add them in Settings first</div>';
      return;
    }

    container.innerHTML = techs.map(t => `
      <button class="tech-btn" data-tech-id="${t.id}" onclick="App._selectTech('${t.id}')">
        <span class="tech-btn-dot" style="background:${t.color || '#3B82F6'}"></span>
        ${_esc(t.name)}
        <span class="tech-btn-pct">${t.percent || 0}%</span>
        ${t.isOwner ? '★' : ''}
      </button>
    `).join('');
  }

  function _selectTech(techId) {
    const settings = DB.getSettings();
    const tech = settings.technicians.find(t => t.id === techId);
    if (!tech) return;

    // Update hidden field
    const hiddenField = document.getElementById('f-tech-id');
    if (hiddenField) hiddenField.value = techId;

    // Update button states
    document.querySelectorAll('.tech-btn').forEach(btn => {
      btn.classList.toggle('selected', btn.dataset.techId === techId);
    });

    // Auto-fill payout %
    const pctField = document.getElementById('f-tech-pct');
    if (pctField && (!pctField.value || pctField.value === '0')) {
      pctField.value = tech.percent || 0;
    }

    _state.newJobDraft.assignedTechId   = techId;
    _state.newJobDraft.assignedTechName = tech.name;
    _state.newJobDraft.isSelfAssigned   = !!tech.isOwner;
  }

  // ── SOURCE DROPDOWN ──────────────────────────────────

  function _channelOpts(cur) {
    return '<option value="">— pick —</option>' + Pipeline.CHANNELS.map(c => `<option value="${_esc(c)}" ${c === cur ? 'selected' : ''}>${_esc(c)}</option>`).join('');
  }

  function _populateSourceDropdown() {
    const chEl = document.getElementById('f-channel');
    if (chEl) chEl.innerHTML = _channelOpts(chEl.value);   // keep the pick: this runs on every settings sync
    const select = document.getElementById('f-source');
    if (!select) return;
    const settings = DB.getSettings();
    const sources  = settings.leadSources || [];
    const user = Auth.getUser();

    console.log('[SOURCE DROPDOWN] === POPULATING SOURCE DROPDOWN ===');
    console.log('[SOURCE DROPDOWN] Current user:', user);
    console.log('[SOURCE DROPDOWN] User role:', user?.role);
    console.log('[SOURCE DROPDOWN] Is dispatcher?', Auth.isDispatcher());
    console.log('[SOURCE DROPDOWN] Is admin?', Auth.isAdmin());
    console.log('[SOURCE DROPDOWN] Settings object:', settings);
    console.log('[SOURCE DROPDOWN] All sources from settings:', sources);
    console.log('[SOURCE DROPDOWN] Sources count:', sources.length);

    // CRITICAL CHECK: If no sources loaded, settings might not be synced yet
    if (sources.length === 0) {
      console.error('[SOURCE DROPDOWN] ⚠️ NO LEAD SOURCES IN SETTINGS! This will cause dropdown to show only My Lead');
      console.error('[SOURCE DROPDOWN] Settings sync may have failed or not completed yet');
    }

    // Filter sources based on dispatcher permissions
    let filteredSources = sources;
    let allowedSourceNames = null;

    if (Auth.isDispatcher()) {
      const user = Auth.getUser();
      allowedSourceNames = user?.allowedLeadSources || null;

      console.log('[SOURCE FILTER] Dispatcher detected');
      console.log('[SOURCE FILTER] User:', user);
      console.log('[SOURCE FILTER] Allowed sources:', allowedSourceNames);
      console.log('[SOURCE FILTER] All sources:', sources.map(s => s.name));

      if (allowedSourceNames && allowedSourceNames.length > 0) {
        // Filter to only show allowed sources (case-insensitive)
        const allowedNamesLower = allowedSourceNames.map(n => n.toLowerCase());
        filteredSources = sources.filter(s => allowedNamesLower.includes(s.name.toLowerCase()));
        console.log('[SOURCE FILTER] Filtered to:', filteredSources.map(s => s.name));
      } else {
        console.log('[SOURCE FILTER] WARNING: No allowed sources set - blocking all sources');
        filteredSources = []; // Don't show any sources if none are allowed
      }
    }

    // Build dropdown with filtered sources
    console.log('[SOURCE DROPDOWN] Filtered sources:', filteredSources);
    console.log('[SOURCE DROPDOWN] Building dropdown...');
    select.innerHTML = '';

    // Add "My Lead" if allowed
    const shouldShowMyLead = !Auth.isDispatcher() || !allowedSourceNames || allowedSourceNames.includes('my_lead');
    console.log('[SOURCE DROPDOWN] Should show My Lead?', shouldShowMyLead);
    if (shouldShowMyLead) {
      select.innerHTML = `<option value="my_lead">My Lead (Direct)</option>`;
      console.log('[SOURCE DROPDOWN] Added "My Lead" option');
    }

    console.log('[SOURCE DROPDOWN] Adding', filteredSources.length, 'source options...');
    filteredSources.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.name} (${s.contractorPercent || 0}%)`;
      select.appendChild(opt);
      console.log('[SOURCE DROPDOWN] Added source:', s.name, 'ID:', s.id);
    });

    // Log final dropdown state
    console.log('[SOURCE DROPDOWN] Final dropdown options:', Array.from(select.options).map(o => ({ value: o.value, text: o.textContent })));

    // Auto-select and disable if dispatcher has only one allowed source
    if (Auth.isDispatcher() && allowedSourceNames && allowedSourceNames.length === 1) {
      const sourceName = allowedSourceNames[0];
      console.log('[SOURCE DROPDOWN] Dispatcher with single source, auto-selecting:', sourceName);
      if (sourceName.toLowerCase() === 'my_lead' || sourceName === 'my_lead') {
        select.value = 'my_lead';
      } else {
        // Case-insensitive search for the source
        const source = sources.find(s => s.name.toLowerCase() === sourceName.toLowerCase());
        if (source) {
          select.value = source.id;
          console.log('[SOURCE DROPDOWN] Auto-selected source:', source.name, 'ID:', source.id);
        }
      }
      select.disabled = true;
      select.style.opacity = '0.6';
      select.style.cursor = 'not-allowed';
      console.log('[SOURCE DROPDOWN] Dropdown disabled (single source)');
    } else {
      select.disabled = false;
      select.style.opacity = '1';
      select.style.cursor = '';
    }
    console.log('[SOURCE DROPDOWN] === DONE POPULATING ===');
  }

  function onSourceChange() {
    const val = document.getElementById('f-source')?.value;
    const contractorSection = document.getElementById('contractor-section');
    if (!contractorSection) return;

    if (!val || val === 'my_lead') {
      contractorSection.classList.add('hidden');
      const pctField = document.getElementById('f-contractor-pct');
      if (pctField) pctField.value = '0';
    } else {
      contractorSection.classList.remove('hidden');
      // Pre-fill contractor % from preset
      const settings = DB.getSettings();
      const source = settings.leadSources.find(s => s.id === val);
      if (source) {
        const pctField = document.getElementById('f-contractor-pct');
        if (pctField) pctField.value = source.contractorPercent || 0;
        const nameField = document.getElementById('f-contractor');
        if (nameField) nameField.value = source.name || '';
      }
    }
  }

  // ── PAYMENT METHOD ───────────────────────────────────

  function selectPayMethod(btn) {
    // No-op: payment method removed from new job form
    // Payment method now only selected in close job modal
  }

  // ── PAYOUT PREVIEW ──────────────────────────────────

  function updatePayoutPreview() {
    // No-op: financial fields removed from new job form
    // Payout preview now only shown in close job modal
  }

  // ── SAVE JOB ─────────────────────────────────────────

  function saveNewJob() {
    return _withLoading('btn-save-job', _doSaveNewJob);
  }

  async function _doSaveNewJob() {
    if (!Auth.canCreateJobs()) {
      showToast('Only admins and dispatchers can create jobs', 'error');
      return;
    }
    const name   = document.getElementById('f-name')?.value?.trim();
    const phone  = document.getElementById('f-phone')?.value?.trim();
    const techId = document.getElementById('f-tech-id')?.value;

    if (!name)  { showToast('Enter customer name', 'warning'); return; }
    if (!phone) { showToast('Enter phone number', 'warning');  return; }

    const settings = DB.getSettings();
    const tech = settings.technicians.find(t => t.id === techId);
    const sourceValue = document.getElementById('f-source')?.value || 'my_lead';
    // Convert source ID to name for permissions matching
    let source = sourceValue;
    if (sourceValue !== 'my_lead') {
      const leadSource = settings.leadSources?.find(ls => ls.id === sourceValue);
      source = leadSource ? leadSource.name : sourceValue;
    }
    const state  = document.getElementById('f-state')?.value  || settings.defaultState || 'NY';

    // Financial fields removed from new job form - set when closing job
    const techPct  = tech?.percent || 60;
    const contrPct = parseFloat(document.getElementById('f-contractor-pct')?.value) || 0;
    const contrName = document.getElementById('f-contractor')?.value?.trim() || '';
    const isSelf   = tech?.isOwner || false;

    const job = {
      jobId:           DB.generateId(),
      status:          'new',
      createdBy:       Auth.getUser()?.id || null,
      customerName:    name,
      phone:           LeadParser.formatPhone(phone),
      address:         document.getElementById('f-address')?.value?.trim() || '',
      city:            document.getElementById('f-city')?.value?.trim()    || '',
      state,
      zip:             document.getElementById('f-zip')?.value?.trim()     || '',
      scheduledDate:   document.getElementById('f-date')?.value            || '',
      scheduledTime:   document.getElementById('f-time')?.value            || '',
      description:     document.getElementById('f-description')?.value?.trim() || '',
      notes:           document.getElementById('f-notes')?.value?.trim()   || '',
      jobType:         _state.newJobDraft.jobType || Pipeline.guessType(document.getElementById('f-description')?.value || ''),
      rawLead:         _state.newJobDraft.rawLead || '',
      source:          source,
      leadChannel:     document.getElementById('f-channel')?.value || '',
      contractorName:  contrName,
      contractorPct:   contrPct,
      ownerPct:        100 - techPct - contrPct,
      assignedTechId:  techId,
      assignedTechName:tech?.name || '',
      isSelfAssigned:  isSelf,
      techPercent:     techPct,
      estimatedTotal:  0,
      jobTotal:        0,
      partsCost:       0,
      taxAmount:       0,
      techPayout:      0,
      ownerPayout:     0,
      contractorFee:   0,
      paymentMethod:   'cash',
      photos:          [],
      isRecurringCustomer: _state.newJobDraft.isRecurringCustomer || false,
      syncStatus:      'pending',
    };

    // Update status based on whether scheduled
    if (job.scheduledDate) job.status = 'scheduled';

    try {
      await DB.saveJob(job);
    } catch (e) {
      showToast('Failed to save job: ' + (e.message || 'unknown error'), 'error');
      return;
    }

    // Push to Google Sheets immediately
    SyncManager.queueJob(job.jobId);
    SyncManager.syncJob(job).then(r => {
      if (!r.success) showToast('Saved — Sheets sync pending (check Settings URL)', 'warning');
    }).catch(() => {});

    DB.clearDraft();
    showToast(`Job saved — ${name}`, 'success');
    navigate('job-detail');
    openJobDetail(job.jobId);
  }

  function _autosaveDraft() {
    DB.saveDraft({
      rawLead:      document.getElementById('raw-lead-input')?.value,
      name:         document.getElementById('f-name')?.value,
      phone:        document.getElementById('f-phone')?.value,
      address:      document.getElementById('f-address')?.value,
      city:         document.getElementById('f-city')?.value,
      state:        document.getElementById('f-state')?.value,
      zip:          document.getElementById('f-zip')?.value,
      date:         document.getElementById('f-date')?.value,
      time:         document.getElementById('f-time')?.value,
      description:  document.getElementById('f-description')?.value,
      notes:        document.getElementById('f-notes')?.value,
      source:       document.getElementById('f-source')?.value,
      techId:       document.getElementById('f-tech-id')?.value,
      techPct:      document.getElementById('f-tech-pct')?.value,
      total:        document.getElementById('f-total-est')?.value,
      parts:        document.getElementById('f-parts-est')?.value,
      step:         _state.currentStep,
    });
  }

  function _checkDraft() {
    const draft = DB.getDraft();
    if (!draft) return;
    // Only show if user is already on step > 1 or has meaningful data
    if (draft.name && draft.step > 1) {
      showToast('Draft restored', 'info');
      // Restore fields
      if (draft.rawLead)     { const el = document.getElementById('raw-lead-input'); if(el) el.value = draft.rawLead; }
      if (draft.name)        { const el = document.getElementById('f-name');         if(el) el.value = draft.name; }
      if (draft.phone)       { const el = document.getElementById('f-phone');        if(el) el.value = draft.phone; }
      if (draft.address)     { const el = document.getElementById('f-address');      if(el) el.value = draft.address; }
      if (draft.city)        { const el = document.getElementById('f-city');         if(el) el.value = draft.city; }
      if (draft.state)       { const el = document.getElementById('f-state');        if(el) el.value = draft.state; }
      if (draft.zip)         { const el = document.getElementById('f-zip');          if(el) el.value = draft.zip; }
      if (draft.date)        { const el = document.getElementById('f-date');         if(el) el.value = draft.date; }
      if (draft.time)        { const el = document.getElementById('f-time');         if(el) el.value = draft.time; }
      if (draft.description) { const el = document.getElementById('f-description'); if(el) el.value = draft.description; }
      if (draft.notes)       { const el = document.getElementById('f-notes');        if(el) el.value = draft.notes; }
      if (draft.source)      { const el = document.getElementById('f-source');       if(el) el.value = draft.source; }
      if (draft.techId)      { const el = document.getElementById('f-tech-id');      if(el) el.value = draft.techId; _selectTech(draft.techId); }
      if (draft.techPct)     { const el = document.getElementById('f-tech-pct');     if(el) el.value = draft.techPct; }
      if (draft.total)       { const el = document.getElementById('f-total-est');    if(el) el.value = draft.total; }
      if (draft.parts)       { const el = document.getElementById('f-parts-est');    if(el) el.value = draft.parts; }
      if (draft.step)        goToStep(Math.min(draft.step, 2));
    }
  }

  // ══════════════════════════════════════════════════════════
  // JOB DETAIL VIEW
  // ══════════════════════════════════════════════════════════

  function openJobDetail(jobId, retryCount = 0) {
    console.log('[App] Opening job:', jobId, 'retry:', retryCount);

    // Prevent infinite loop
    if (retryCount > 2) {
      console.error('[App] Max retries exceeded for job:', jobId);
      navigate('jobs');
      showToast('❌ Cannot load this job - data is corrupted. Use CLEAR CACHE in Settings.', 'error');
      return;
    }

    const job = DB.getJobById(jobId);
    if (!job) {
      console.error('[App] Job not found in cache:', jobId);
      if (retryCount === 0) {
        showToast('Job not in cache - fetching fresh...', 'warning');
        // Sync from remote and try again
        DB.syncJobsFromRemote().then(() => {
          const retryJob = DB.getJobById(jobId);
          if (retryJob) {
            openJobDetail(jobId, retryCount + 1);
          } else {
            navigate('jobs');
            showToast('Job no longer exists', 'error');
          }
        });
      } else {
        navigate('jobs');
        showToast('❌ Job not found after sync', 'error');
      }
      return;
    }

    _state.currentJobId = jobId;
    navigate('job-detail');

    const container = document.getElementById('job-detail-content');
    if (!container) {
      console.error('[App] job-detail-content container not found');
      navigate('jobs');
      return;
    }

    try {
      container.innerHTML = _buildJobDetailHTML(job);
    } catch (error) {
      console.error('[App] Error rendering job - corrupted data:', error);
      console.error('[App] Corrupted job data:', job);

      if (retryCount === 0) {
        // First try: delete from cache and fetch fresh
        showToast('⚠️ Corrupted job data - fetching fresh copy...', 'warning');
        Storage.deleteJob(jobId);

        DB.syncJobsFromRemote().then(() => {
          const freshJob = DB.getJobById(jobId);
          if (freshJob) {
            console.log('[App] Fresh job fetched, retrying...');
            openJobDetail(jobId, retryCount + 1);
          } else {
            navigate('jobs');
            showToast('❌ Could not load job', 'error');
          }
        }).catch(err => {
          console.error('[App] Sync failed:', err);
          navigate('jobs');
          showToast('❌ Sync failed - use CLEAR CACHE in Settings', 'error');
        });
      } else {
        // Already retried - give up
        navigate('jobs');
        showToast('❌ Job data is corrupted. Use CLEAR CACHE button in Settings.', 'error');
      }
    }
  }

  function _buildJobDetailHTML(job) {
    const settings  = DB.getSettings();
    const tech      = job.assignedTechId ? settings.technicians.find(t => t.id === job.assignedTechId) : null;
    const isPaid    = job.status === 'paid';

    const statusBadgeClass = {
      new: 'sb-new', scheduled: 'sb-scheduled',
      in_progress: 'sb-inprogress', closed: 'sb-closed', paid: 'sb-paid',
      follow_up: 'sb-follow_up', lost: 'sb-lost',
    }[job.status] || 'sb-new';

    const statusLabel = {
      new:'New', scheduled:'Scheduled', in_progress:'In Progress', closed:'Closed', paid:'Paid',
      follow_up:'Estimate', lost:'Lost',
    }[job.status] || job.status;

    const total = parseFloat(job.jobTotal) || parseFloat(job.estimatedTotal) || 0;

    // Payout calc display
    const calc = PayoutEngine.calculate({
      jobTotal: total, partsCost: parseFloat(job.partsCost) || 0,
      techPercent: parseFloat(job.techPercent) || 0,
      contractorPct: parseFloat(job.contractorPct) || 0,
      taxOption: job.taxOption || 'none',
      isSelfAssigned: job.isSelfAssigned,
      taxRateNY: settings.taxRateNY,
      taxRateNJ: settings.taxRateNJ,
    });

    // Photos
    const photos = job.photos || [];
    const photoHTML = _buildPhotoGrid(job.jobId, photos);

    // Status actions
    const statusActions = _buildStatusActions(job);

    // Close job button (admin/dispatcher only)
    let closeBtn = '';
    if (Auth.canEditAllJobs()) {
      closeBtn = (job.status !== 'paid')
        ? `<button class="quick-close-btn" onclick="App.showCloseJobModal('${job.jobId}')">
             &#10003; Close Job
           </button>`
        : `<div class="quick-close-btn" style="background:var(--color-surface-3);color:var(--color-text-faint);cursor:default;box-shadow:none">
             &#10003; Paid on ${_formatDate(job.paidAt || '')}
           </div>`;
    }

    // Dispatch — primary action, one tap, fires the same WhatsApp message every
    // job detail used to require Call+Text+Dispatch to approximate.
    const dispatchBtn = Auth.isAdminOrDisp()
      ? `<button class="detail-action-primary-btn dab-primary-dispatch" onclick="event.stopPropagation();App.openDispatchModal('${job.jobId}')">
           <span class="dab-primary-icon">&#128172;</span><span class="dab-primary-label">Dispatch</span>
         </button>`
      : '';

    // Copy Details — identical message body as Dispatch, delivered via clipboard
    // instead of WhatsApp so it can be pasted into SMS/iMessage/anywhere else.
    const copyBtn = Auth.isAdminOrDisp()
      ? `<button class="detail-action-primary-btn dab-primary-copy" onclick="event.stopPropagation();App.openDispatchModal('${job.jobId}','copy')">
           <span class="dab-primary-icon">&#128203;</span><span class="dab-primary-label">Copy Details</span>
         </button>`
      : '';

    // One tap to text the customer (WhatsApp, or copy into iMessage): confirm, on the way,
    // review ask. On an estimate the button is Remind = one follow-up EMAIL (no WhatsApp).
    const wantsReview = job.status === 'paid' && !job.reviewRequestedAt;
    const followUpBtn = Auth.isAdminOrDisp() && job.phone
      ? `<button class="detail-action-btn ${job.status === 'follow_up' ? 'dab-warn' : wantsReview ? 'dab-green' : ''}" onclick="App.openMessageSheet('${job.jobId}')">
           <span class="dab-icon">&#128172;</span><span class="dab-label">${job.status === 'follow_up' ? 'Remind' : wantsReview ? 'Review' : 'Text'}</span>
         </button>`
      : '';

    return `
      <!-- Hero -->
      <div class="detail-hero">
        <div class="detail-name">${_esc(job.customerName || 'Unknown Customer')}</div>
        <div class="detail-hero-row">
          <span class="status-badge ${statusBadgeClass}">${statusLabel}</span>
          ${job.jobType ? `<span class="type-chip-static">${_esc(Pipeline.typeName(job.jobType, settings))}</span>` : ''}
          ${job.isRecurringCustomer ? '<span class="returning-badge">&#128260; Returning</span>' : ''}
          ${job.photos?.length ? `<span style="font-size:12px;color:var(--color-text-muted)">&#128247; ${job.photos.length} photo${job.photos.length!==1?'s':''}</span>` : ''}
        </div>
        ${_stageStripHTML(job)}
      </div>

      <!-- Primary Action Row — Dispatch + Copy Details, same message, two delivery paths -->
      ${(dispatchBtn || copyBtn) ? `<div class="detail-action-primary">${dispatchBtn}${copyBtn}</div>` : ''}

      <!-- Secondary Action Bar -->
      <div class="detail-action-bar">
        ${followUpBtn}
        ${job.address ? `<button class="detail-action-btn" onclick="App.navigateToJob('${job.jobId}')"><span class="dab-icon">&#128205;</span><span class="dab-label">Navigate</span></button>` : ''}
        ${Auth.isAdminOrDisp() && (job.status === 'paid' || job.status === 'closed') ? `<button class="detail-action-btn dab-green" onclick="App.openClosingSheet('${job.jobId}')"><span class="dab-icon">&#129534;</span><span class="dab-label">Closing</span></button>` : ''}
        ${Auth.canEditAllJobs() ? `<button class="detail-action-btn" onclick="App.showEditJobModal('${job.jobId}')"><span class="dab-icon">&#9998;</span><span class="dab-label">Edit</span></button>` : ''}
      </div>

      <!-- Status Actions (change job status) -->
      ${statusActions}
      ${_estimatePanelHTML(job)}

      <!-- Close Job -->
      ${closeBtn}

      <!-- Financials FIRST for paid/closed jobs (admin sees money immediately) -->
      ${(job.status === 'paid' || job.status === 'closed') && !Auth.isDispatcher() && total > 0 ? `
      <div class="detail-section" id="ds-financials-top">
        <div class="detail-section-title" onclick="App.toggleDetailSection('ds-financials-top')">
          ${Auth.isTechOrContractor() ? 'Your Payout' : 'Financials'} <span class="section-chevron">›</span>
        </div>
        <div class="detail-section-body">
          ${PayoutEngine.renderBreakdownHTML(calc, job.assignedTechName || 'Tech', '', Auth.getUser()?.role || 'admin')}
        </div>
      </div>` : ''}

      <!-- Customer Info -->
      <div class="detail-section" id="ds-customer">
        <div class="detail-section-title" onclick="App.toggleDetailSection('ds-customer')">
          Customer <span class="section-chevron">›</span>
        </div>
        <div class="detail-section-body">
          <div class="detail-row">
            <div class="detail-row-label">Name</div>
            <div class="detail-row-value">${_esc(job.customerName || '—')}</div>
          </div>
          <div class="detail-row">
            <div class="detail-row-label">Phone</div>
            <div class="detail-row-value">
              ${job.phone ? `<a href="tel:${job.phone.replace(/\D/g,'')}">${_esc(job.phone)}</a> · <span onclick="App.showCustomerHistory('${job.phone.replace(/'/g, "\\'")}')" style="cursor:pointer;color:var(--color-primary);font-size:12px;text-decoration:underline">history</span>` : '—'}
            </div>
          </div>
          <div class="detail-row">
            <div class="detail-row-label">Address</div>
            <div class="detail-row-value">${_esc([job.address, job.city, job.state, job.zip].filter(Boolean).join(', ')) || '—'}</div>
          </div>
        </div>
      </div>

      <!-- Schedule -->
      <div class="detail-section" id="ds-schedule">
        <div class="detail-section-title" onclick="App.toggleDetailSection('ds-schedule')">
          Schedule <span class="section-chevron">›</span>
        </div>
        <div class="detail-section-body">
          <div class="detail-row">
            <div class="detail-row-label">Date</div>
            <div class="detail-row-value">${job.scheduledDate ? _formatDate(job.scheduledDate) : '—'}</div>
          </div>
          <div class="detail-row">
            <div class="detail-row-label">Time</div>
            <div class="detail-row-value">${job.scheduledTime ? _formatTime(job.scheduledTime) : '—'}</div>
          </div>
          <div class="detail-row">
            <div class="detail-row-label">Description</div>
            <div class="detail-row-value" style="white-space:pre-wrap">${_esc(job.description || '—')}</div>
          </div>
          <div class="detail-row">
            <div class="detail-row-label">Type</div>
            <div class="detail-row-value">${Auth.canEditAllJobs()
              ? `<select class="type-select" onchange="App.setJobType('${job.jobId}', this.value)"><option value="">— pick —</option>${Pipeline.jobTypes(settings).map(t => `<option value="${_esc(t.id)}" ${t.id === job.jobType ? 'selected' : ''}>${_esc(t.name)}</option>`).join('')}</select>`
              : _esc(Pipeline.typeName(job.jobType, settings) || '—')}</div>
          </div>
          <div class="detail-row">
            <div class="detail-row-label">Found us on</div>
            <div class="detail-row-value">${Auth.canEditAllJobs()
              ? `<select class="type-select" onchange="App.setLeadChannel('${job.jobId}', this.value)">${_channelOpts(job.leadChannel)}</select>`
              : _esc(job.leadChannel || '—')}</div>
          </div>
        </div>
      </div>

      <!-- Assignment -->
      <div class="detail-section collapsed" id="ds-assignment">
        <div class="detail-section-title" onclick="App.toggleDetailSection('ds-assignment')">
          Assignment <span class="section-chevron">›</span>
        </div>
        <div class="detail-section-body">
          <div class="detail-row">
            <div class="detail-row-label">Technician</div>
            <div class="detail-row-value" style="display:flex;align-items:center;gap:6px;justify-content:flex-end">
              ${tech ? `<span class="tech-dot" style="background:${tech.color||'#60A5FA'}"></span>` : ''}
              ${_esc(job.assignedTechName || '—')}${job.isSelfAssigned ? ' ★' : ''}
            </div>
          </div>
          <div class="detail-row">
            <div class="detail-row-label">Company</div>
            <div class="detail-row-value">${job.source === 'my_lead' ? 'My Lead (Direct)' : _esc(job.contractorName || job.source || '—')}</div>
          </div>
          ${job.contractorPct > 0 ? `
          <div class="detail-row">
            <div class="detail-row-label">Contractor %</div>
            <div class="detail-row-value">${job.contractorPct}%</div>
          </div>` : ''}
          <div class="detail-row">
            <div class="detail-row-label">Payment</div>
            <div class="detail-row-value" style="text-transform:capitalize">${job.paymentMethod || '—'}</div>
          </div>
        </div>
      </div>

      <!-- Financials (skipped for paid/closed since shown at top above) -->
      ${!Auth.isDispatcher() && !((job.status === 'paid' || job.status === 'closed') && total > 0) && (total > 0 || Auth.isTechOrContractor() && (parseFloat(job.techPayout) > 0 || parseFloat(job.contractorFee) > 0)) ? `
      <div class="detail-section collapsed" id="ds-financials">
        <div class="detail-section-title" onclick="App.toggleDetailSection('ds-financials')">
          ${Auth.isTechOrContractor() ? 'Your Payout' : 'Financials'} <span class="section-chevron">›</span>
        </div>
        <div class="detail-section-body">
          ${total > 0 || isPaid ? PayoutEngine.renderBreakdownHTML(calc, job.assignedTechName || 'Tech', '', Auth.getUser()?.role || 'admin') : `
            <div class="detail-row">
              <div class="detail-row-label">Status</div>
              <div class="detail-row-value" style="color:var(--color-text-faint)">Enter total when closing job</div>
            </div>
          `}
        </div>
      </div>` : ''}

      <!-- Notes -->
      ${job.notes ? `
      <div class="detail-section collapsed" id="ds-notes">
        <div class="detail-section-title" onclick="App.toggleDetailSection('ds-notes')">
          Notes <span class="section-chevron">›</span>
        </div>
        <div class="detail-section-body">
          <div style="padding:var(--sp-md);font-size:var(--font-sm);line-height:1.6;white-space:pre-wrap;color:var(--color-text)">
            ${_esc(job.notes)}
          </div>
        </div>
      </div>` : ''}

      <!-- Closing notes (what the tech found / did) -->
      ${job.closingDetails ? `
      <div class="detail-section" id="ds-closing">
        <div class="detail-section-title" onclick="App.toggleDetailSection('ds-closing')">
          Closing notes <span class="section-chevron">›</span>
        </div>
        <div class="detail-section-body">
          <div style="padding:var(--sp-md);font-size:var(--font-sm);line-height:1.6;white-space:pre-wrap;color:var(--color-text)">
            ${_esc(job.closingDetails)}
          </div>
        </div>
      </div>` : ''}

      <!-- Photos -->
      <div class="detail-section collapsed" id="ds-photos">
        <div class="detail-section-title" onclick="App.toggleDetailSection('ds-photos')">
          Photos (${photos.length}) <span class="section-chevron">›</span>
        </div>
        <div class="detail-section-body">
          ${photoHTML}
          <input type="file" id="photo-input-${job.jobId}" accept="image/*" multiple capture="environment"
                 style="display:none" onchange="App.handlePhotoUpload(event, '${job.jobId}')">
        </div>
      </div>

      <!-- Danger (admin only) -->
      ${Auth.isAdmin() ? `
      <div style="margin-top:var(--sp-md)">
        <button class="btn btn-danger btn-full" onclick="App.confirmDeleteJob('${job.jobId}')">
          Delete Job
        </button>
      </div>` : ''}
    `;
  }

  function _buildStatusActions(job) {
    if (job.status === 'paid' || job.status === 'closed') return '';
    // A lost job must be recoverable — offer Reopen instead of a dead-end.
    if (job.status === 'lost') {
      if (!Auth.isAdminOrDisp()) return '';
      return `<div class="status-action-row">
        <button class="status-action-btn sab-reopen" onclick="App.reopenJob('${job.jobId}')">&#8617; Reopen Job</button>
      </div>`;
    }
    return `<div class="status-action-row">
      <button class="status-action-btn sab-est ${job.status==='follow_up'?'current':''}" onclick="App.showEstimateModal('${job.jobId}')">Estimate</button>
      <button class="status-action-btn sab-lst" onclick="App.openLostSheet('${job.jobId}')">Mark Lost</button>
    </div>`;
  }

  // Revert a lost job back into the active pipeline.
  function reopenJob(jobId) {
    if (!Auth.isAdminOrDisp()) { showToast('Not authorized', 'error'); return; }
    const job = DB.getJobById(jobId);
    if (!job) return;
    if (job.status !== 'lost') return;
    // Back to scheduled if it has a date, otherwise a fresh new lead.
    setJobStatus(jobId, job.scheduledDate ? 'scheduled' : 'new');
    showToast('Job reopened', 'success');
  }

  // ══════════════════════════════════════════════════════════
  // ESTIMATE — amount + details + follow-up reminder day.
  // Reuses existing persisted columns: estimated_total, notes, follow_up_at.
  // ══════════════════════════════════════════════════════════

  // follow_up_at is a TIMESTAMPTZ stored at noon UTC so the YYYY-MM-DD prefix
  // is the reminder day in every timezone. Never parse it into a local Date.
  function _followUpDay(job) {
    return (job?.followUpAt || '').slice(0, 10);
  }

  function showEstimateModal(jobId) {
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }
    if (!Auth.canEditAllJobs()) { showToast('Not authorized to set an estimate', 'error'); return; }

    const body = document.getElementById('modal-estimate-body');
    if (!body) return;

    const amount = parseFloat(job.estimatedTotal) || 0;
    // First reminder lands on the cadence (tomorrow), not today.
    const day    = _followUpDay(job) || Pipeline.nextFollowUpDay(_todayStr(), job.followUpCount || 0) || _todayStr();

    body.innerHTML = `
      <div class="field-group">
        <label class="field-label">Estimate Amount ($)</label>
        <input type="number" id="est-amount" class="field-input" inputmode="decimal"
               placeholder="0" step="0.01" min="0" value="${amount || ''}">
      </div>

      <div class="field-group">
        <label class="field-label">Details</label>
        <textarea id="est-details" class="field-input" rows="5"
                  placeholder="What was quoted, parts, customer objections…"
                  style="resize:vertical;min-height:110px">${_esc(job.notes || '')}</textarea>
      </div>

      <div class="field-group">
        <label class="field-label">Remind Me On</label>
        <input type="date" id="est-followup" class="field-input" value="${day}" min="${_todayStr()}">
        <div style="font-size:12px;color:var(--color-text-muted);margin-top:6px">
          Shows on that day's schedule as a follow-up, not a job.
        </div>
      </div>

      <div style="display:flex;gap:8px;margin-top:4px">
        <button class="btn btn-secondary" style="flex:1" onclick="App.closeModal()">Cancel</button>
        <button class="btn btn-success" style="flex:2;font-weight:800"
                onclick="App.saveEstimate('${job.jobId}')">Save Estimate</button>
      </div>
    `;

    showModal('modal-estimate');
  }

  function saveEstimate(jobId) {
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }
    if (!Auth.canEditAllJobs()) { showToast('Not authorized to set an estimate', 'error'); return; }

    const amount  = parseFloat(document.getElementById('est-amount')?.value) || 0;
    const details = document.getElementById('est-details')?.value?.trim() || '';
    const day     = document.getElementById('est-followup')?.value || '';

    if (amount <= 0)                     { showToast('Enter the estimate amount', 'warning'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { showToast('Pick a reminder day', 'warning'); return; }

    DB.saveJob({
      ...job,
      status:         'follow_up',
      estimatedTotal: amount,
      notes:          details,
      followUpAt:     day + 'T12:00:00Z',
    });
    SyncManager.queueJob(jobId);

    closeModal();
    showToast(`Estimate $${amount.toFixed(2)} — follow up ${_formatDate(day)}`, 'success');

    const container = document.getElementById('job-detail-content');
    const updated   = DB.getJobById(jobId);
    if (container && updated) container.innerHTML = _buildJobDetailHTML(updated);
  }

  function _buildPhotoGrid(jobId, photos) {
    // CRITICAL: Ensure photos is ALWAYS an array
    let photoArray = [];
    if (Array.isArray(photos)) {
      photoArray = photos;
    } else if (typeof photos === 'string') {
      try {
        const parsed = JSON.parse(photos);
        photoArray = Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        console.error('[App] Failed to parse photos string:', e);
        photoArray = [];
      }
    }

    const thumbs = photoArray.map((photo, idx) => {
      const safeSrc = typeof photo.data === 'string' && photo.data.startsWith('data:image/')
        ? photo.data : '';
      return `<img class="photo-thumb" src="${safeSrc}" alt="Photo ${idx+1}"
           onclick="App.viewPhoto('${jobId}', ${idx})">`;
    }).join('');

    const addBtn = `
      <div class="photo-add-btn" onclick="document.getElementById('photo-input-${jobId}').click()">
        <span class="photo-add-icon">+</span>
        <span>Add</span>
      </div>
    `;

    return `<div class="photo-grid">${thumbs}${addBtn}</div>`;
  }

  function setJobStatus(jobId, status) {
    const cooldownKey = `${jobId}:${status}`;
    if (_statusChangingJobs.has(cooldownKey)) return;
    _statusChangingJobs.add(cooldownKey);
    setTimeout(() => _statusChangingJobs.delete(cooldownKey), 2000);

    // Techs/contractors can only update status on jobs assigned to them
    if (Auth.isTechOrContractor()) {
      const user = Auth.getUser();
      const j    = DB.getJobById(jobId);
      if (!j || j.assignedTechId !== user?.id) {
        showToast('Not authorized to update this job', 'error');
        return;
      }
      const allowedForTech = ['in_progress', 'closed'];
      if (!allowedForTech.includes(status)) {
        showToast('Techs can only set status to In Progress or Closed', 'warning');
        return;
      }
    } else if (!Auth.canEditAllJobs()) {
      showToast('Not authorized to change job status', 'error');
      return;
    }

    const job = DB.getJobById(jobId);
    if (!job) return;
    if (job.status === 'paid' && status !== 'paid') {
      showToast('Cannot change status of a paid job', 'warning');
      return;
    }

    DB.saveJob({ ...job, status });
    SyncManager.queueJob(jobId);
    showToast(`Status → ${status.replace('_',' ')}`, 'success');

    // Auto-sync to Google Sheets when job is closed
    if (status === 'closed' && Auth.isAdminOrDisp()) {
      const updatedJob = DB.getJobById(jobId);
      SyncManager.syncJob(updatedJob).then(result => {
        if (result.success && !result.skipped) {
          console.log(`[Auto-sync] Job ${jobId} synced to Google Sheets`);
        }
      }).catch(err => {
        console.warn(`[Auto-sync] Failed for job ${jobId}:`, err);
      });
    }

    // Re-render detail
    const container = document.getElementById('job-detail-content');
    const updated = DB.getJobById(jobId);
    if (container && updated) container.innerHTML = _buildJobDetailHTML(updated);
  }

  // ══════════════════════════════════════════════════════════
  // PHOTO UPLOAD
  // ══════════════════════════════════════════════════════════

  function handlePhotoUpload(event, jobId) {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;

    let processed = 0;
    const job = DB.getJobById(jobId);
    if (!job) return;

    const photos = [...(job.photos || [])];
    const MAX_PHOTOS = 5;

    if (photos.length >= MAX_PHOTOS) {
      showToast(`Maximum ${MAX_PHOTOS} photos per job`, 'warning');
      return;
    }

    const ALLOWED_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
    const allowedFiles = files.filter(f => {
      if (!ALLOWED_TYPES.includes(f.type)) {
        showToast(`${f.name}: only JPEG, PNG, WebP, and GIF allowed`, 'warning');
        return false;
      }
      return true;
    }).slice(0, MAX_PHOTOS - photos.length);

    if (!allowedFiles.length) return;
    allowedFiles.forEach(file => {

      const reader = new FileReader();
      reader.onload = (e) => {
        _compressImage(e.target.result, 800, 0.75, (compressed) => {
          photos.push({
            data:  compressed,
            name:  file.name,
            addedAt: new Date().toISOString(),
          });
          processed++;

          if (processed === allowedFiles.length) {
            DB.saveJob({ ...job, photos });
            showToast(`${allowedFiles.length} photo${allowedFiles.length > 1 ? 's' : ''} added`, 'success');
            const updated = DB.getJobById(jobId);
            const container = document.getElementById('job-detail-content');
            if (container && updated) container.innerHTML = _buildJobDetailHTML(updated);
            SyncManager.queueJob(jobId);
          }
        });
      };
      reader.readAsDataURL(file);
    });

    // Clear input
    event.target.value = '';
  }

  function _compressImage(dataUrl, maxWidth, quality, callback) {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      let { width, height } = img;
      if (width > maxWidth) {
        height = Math.round(height * maxWidth / width);
        width  = maxWidth;
      }
      canvas.width  = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      callback(canvas.toDataURL('image/jpeg', quality));
    };
    img.src = dataUrl;
  }

  function viewPhoto(jobId, idx) {
    const job = DB.getJobById(jobId);
    if (!job || !job.photos || !job.photos[idx]) return;

    _state.photoViewerJobId = jobId;
    _state.photoViewerIdx   = idx;

    const photo = job.photos[idx];
    const body  = document.getElementById('modal-photo-body');
    const title = document.getElementById('photo-modal-title');

    if (title) title.textContent = `Photo ${idx+1} of ${job.photos.length}`;
    if (body) {
      const safeSrc = typeof photo.data === 'string' && photo.data.startsWith('data:image/')
        ? photo.data : '';
      body.innerHTML = `
        <img src="${safeSrc}" alt="Photo" style="width:100%;border-radius:8px;display:block">
        <div class="photo-action-row">
          ${idx > 0 ? `<button class="btn btn-secondary" style="flex:1" onclick="App.viewPhoto('${jobId}', ${idx-1})">&#8249; Prev</button>` : '<div style="flex:1"></div>'}
          <button class="btn btn-danger" style="flex:1" onclick="App.deletePhoto('${jobId}', ${idx})">Delete</button>
          ${idx < job.photos.length-1 ? `<button class="btn btn-secondary" style="flex:1" onclick="App.viewPhoto('${jobId}', ${idx+1})">Next &#8250;</button>` : '<div style="flex:1"></div>'}
        </div>
        <div style="text-align:center;font-size:11px;color:var(--color-text-faint);margin-top:8px">
          Added ${_formatDate(photo.addedAt || '')}
        </div>
      `;
    }

    showModal('modal-photo');
  }

  function deletePhoto(jobId, idx) {
    const job = DB.getJobById(jobId);
    if (!job || !job.photos) return;
    const photos = [...job.photos];
    photos.splice(idx, 1);
    DB.saveJob({ ...job, photos });
    closeModal();
    showToast('Photo deleted', 'success');
    // Refresh detail
    const container = document.getElementById('job-detail-content');
    const updated = DB.getJobById(jobId);
    if (container && updated) container.innerHTML = _buildJobDetailHTML(updated);
  }

  // ══════════════════════════════════════════════════════════
  // CLOSE JOB MODAL
  // ══════════════════════════════════════════════════════════

  function showCloseJobModal(jobId) {
    const job = DB.getJobById(jobId);
    if (!job) return;

    // Tech can only close jobs assigned to them
    if (Auth.isTech() && job.assignedTechId !== Auth.getUser()?.id) {
      showToast('You can only close jobs assigned to you', 'error');
      return;
    }

    // Admin/dispatcher can close any job
    if (!Auth.canEditAllJobs() && !Auth.isTech()) {
      showToast('Not authorized to close jobs', 'error');
      return;
    }

    if (job.status === 'paid') { showToast('Job already paid', 'info'); return; }

    _state.closeJobId = jobId;

    const settings = DB.getSettings();
    const tech = job.assignedTechId ? settings.technicians.find(t => t.id === job.assignedTechId) : null;
    const currentTotal = parseFloat(job.jobTotal) || parseFloat(job.estimatedTotal) || 0;

    const body = document.getElementById('modal-close-job-body');
    body.innerHTML = `
      <div class="close-job-summary">
        <div class="close-job-customer">${_esc(job.customerName || '')}</div>
        <div class="close-job-address">${_esc(job.address || '')} · ${_esc(job.phone || '')}</div>
      </div>

      <div class="field-group">
        <label class="field-label">Final Job Total (what customer paid)</label>
        <div class="currency-input">
          <span class="currency-symbol">$</span>
          <input type="number" id="close-total" class="field-input currency-field"
                 placeholder="0.00" step="0.01" min="0" value="${currentTotal || ''}"
                 oninput="App._updateClosePreview()">
        </div>
      </div>

      <div class="field-group">
        <label class="field-label">Parts / Materials Cost</label>
        <div class="currency-input">
          <span class="currency-symbol">$</span>
          <input type="number" id="close-parts" class="field-input currency-field"
                 placeholder="0.00" step="0.01" min="0" value="${job.partsCost || ''}"
                 oninput="App._updateClosePreview()">
        </div>
      </div>

      <div class="field-group">
        <label class="field-label">Tax</label>
        <div class="payment-methods" id="close-tax-picker">
          <button class="pay-btn ${!job.taxOption||job.taxOption==='none'?'active':''}" data-tax="none" onclick="App._closeTaxSelect(this)">No Tax</button>
          <button class="pay-btn ${job.taxOption==='ny'?'active':''}" data-tax="ny" onclick="App._closeTaxSelect(this)">NY Tax</button>
          <button class="pay-btn ${job.taxOption==='nj'?'active':''}" data-tax="nj" onclick="App._closeTaxSelect(this)">NJ Tax</button>
        </div>
        <input type="hidden" id="close-tax-option" value="${job.taxOption||'none'}">
      </div>

      <div class="field-group">
        <label class="field-label">Tech Payout % ${tech ? `(${_esc(tech.name)})` : '(no tech assigned)'}</label>
        <input type="number" id="close-tech-pct" class="field-input"
               placeholder="0" step="0.1" min="0" max="100"
               value="${parseFloat(job.techPercent) || 0}"
               oninput="App._updateClosePreview()">
      </div>

      <div id="close-payout-preview" class="payout-preview">
        <div class="empty-state-sm">Enter job total above</div>
      </div>

      <div class="field-group">
        <label class="field-label">Payment Method</label>
        <div class="payment-methods" id="close-pay-methods">
          <button class="pay-btn ${job.paymentMethod==='cash'  ?'active':''}" data-method="cash"  onclick="App._closeSelectPay(this)">Cash</button>
          <button class="pay-btn ${job.paymentMethod==='zelle' ?'active':''}" data-method="zelle" onclick="App._closeSelectPay(this)">Zelle</button>
          <button class="pay-btn ${job.paymentMethod==='check' ?'active':''}" data-method="check" onclick="App._closeSelectPay(this)">Check</button>
          <button class="pay-btn ${job.paymentMethod==='card'  ?'active':''}" data-method="card"  onclick="App._closeSelectPay(this)">Card</button>
        </div>
        <input type="hidden" id="close-pay-method" value="${job.paymentMethod || 'cash'}">
      </div>

      <div class="field-group">
        <label class="field-label">Closing Details (optional)</label>
        <textarea id="close-details" class="field-input" placeholder="Add notes about the job..." style="resize:vertical;min-height:80px">${_esc(job.closingDetails || '')}</textarea>
      </div>

      <div style="display:flex;gap:8px;margin-top:4px">
        <button class="btn btn-secondary" style="flex:1" onclick="App.closeModal()">Cancel</button>
        <button class="btn" style="flex:1;background:#ff9800;color:white;font-weight:800"
                onclick="App.markJobLost('${jobId}')">
          Lost
        </button>
        <button class="btn btn-success" style="flex:1;font-size:16px;font-weight:800"
                onclick="App.finalizeJob('${jobId}')">
          &#10003; Close Job
        </button>
      </div>

    `;

    if (currentTotal > 0) _updateClosePreview();

    showModal('modal-close-job');
  }

  function _closeSelectPay(btn) {
    document.querySelectorAll('#close-pay-methods .pay-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const h = document.getElementById('close-pay-method');
    if (h) h.value = btn.dataset.method;
  }

  function _closeTaxSelect(btn) {
    document.querySelectorAll('#close-tax-picker .pay-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const h = document.getElementById('close-tax-option');
    if (h) h.value = btn.dataset.tax;
    _updateClosePreview();
  }

  function _reportsSetSource(value) {
    _state.reportsSourceFilter = value || '';
    renderReportsDashboard();
  }

  // Build round-hour options for service business hours: 6 AM through 8 PM.
  // Latest AM = 9 AM. No 9/10/11 PM.
  function _buildHourOptions(selectedHour) {
    const opts = ['<option value="">—</option>'];
    for (let h = 6; h <= 20; h++) {
      const ampm = h >= 12 ? 'PM' : 'AM';
      const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
      const sel = h === selectedHour ? 'selected' : '';
      opts.push(`<option value="${h}" ${sel}>${h12} ${ampm}</option>`);
    }
    return opts.join('');
  }

  // Pull start/end hour from "HH-HH" window string (or empty).
  function _parseHourFromWindow(windowStr, which) {
    if (!windowStr || !windowStr.includes('-')) return null;
    const [s, e] = windowStr.split('-').map(n => parseInt(n, 10));
    if (which === 'from') return Number.isFinite(s) ? s : null;
    if (which === 'to')   return Number.isFinite(e) ? e : null;
    return null;
  }

  // Concat From/To into "HH-HH" and write to hidden edit-time field.
  function _editSyncTimeWindow() {
    const from = document.getElementById('edit-time-from')?.value;
    const to   = document.getElementById('edit-time-to')?.value;
    const hidden = document.getElementById('edit-time');
    if (!hidden) return;
    if (from === '' || to === '') { hidden.value = ''; return; }
    hidden.value = `${String(from).padStart(2,'0')}-${String(to).padStart(2,'0')}`;
  }

  // Same for new-job form (f-time From/To).
  function _newSyncTimeWindow() {
    const from = document.getElementById('f-time-from')?.value;
    const to   = document.getElementById('f-time-to')?.value;
    const hidden = document.getElementById('f-time');
    if (!hidden) return;
    if (from === '' || to === '') { hidden.value = ''; return; }
    hidden.value = `${String(from).padStart(2,'0')}-${String(to).padStart(2,'0')}`;
  }

  // When tech picked in Edit modal, auto-fill payout % from tech's default. Still editable.
  // "No Tech Assigned" leaves whatever % the user typed — calc still respects it.
  function _editAutoFillPayout(selectEl) {
    if (!selectEl) return;
    const opt = selectEl.options[selectEl.selectedIndex];
    const pct = parseFloat(opt?.dataset?.pct);
    const pctInput = document.getElementById('edit-tech-pct');
    if (!pctInput || pctInput.disabled) return;
    if (Number.isFinite(pct) && pct > 0) pctInput.value = pct;
  }

  function _editSelectPay(btn) {
    document.querySelectorAll('#edit-pay-methods .pay-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const h = document.getElementById('edit-pay-method');
    if (h) h.value = btn.dataset.method;
  }

  function _editTaxSelect(btn) {
    document.querySelectorAll('#edit-tax-picker .pay-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const h = document.getElementById('edit-tax-option');
    if (h) h.value = btn.dataset.tax;
  }

  function _updateClosePreview() {
    const job  = _state.closeJobId ? DB.getJobById(_state.closeJobId) : null;
    if (!job)  return;

    const settings = DB.getSettings();
    const total  = parseFloat(document.getElementById('close-total')?.value) || 0;
    const parts  = parseFloat(document.getElementById('close-parts')?.value) || 0;

    if (total === 0) {
      const prev = document.getElementById('close-payout-preview');
      if (prev) prev.innerHTML = '<div class="empty-state-sm">Enter job total above</div>';
      return;
    }

    const tech = job.assignedTechId ? settings.technicians.find(t => t.id === job.assignedTechId) : null;
    const taxOption = document.getElementById('close-tax-option')?.value || 'none';

    // Lookup lead source percentage if not already set
    let contractorPct = parseFloat(job.contractorPct) || 0;
    if (contractorPct === 0 && job.source && job.source !== 'my_lead') {
      const leadSource = settings.leadSources?.find(ls => ls.name === job.source);
      if (leadSource) {
        contractorPct = parseFloat(leadSource.contractorPercent) || 0;
      }
    }

    const techPctInput = document.getElementById('close-tech-pct');
    const techPctVal = techPctInput
      ? (parseFloat(techPctInput.value) || 0)
      : (parseFloat(job.techPercent) || 0);

    const calc = PayoutEngine.calculate({
      jobTotal: total, partsCost: parts,
      techPercent: techPctVal,
      contractorPct,
      taxOption,
      isSelfAssigned: job.isSelfAssigned,
      taxRateNY: settings.taxRateNY,
      taxRateNJ: settings.taxRateNJ,
    });

    const prev = document.getElementById('close-payout-preview');
    if (prev) {
      // Preserve id so re-renders on subsequent keystrokes still find the element
      const viewerRole = Auth.getUser()?.role || 'admin';
      prev.outerHTML = PayoutEngine.renderBreakdownHTML(calc, tech?.name || 'Tech', 'close-payout-preview', viewerRole);
    }
  }

  function finalizeJob(jobId) {
    const job = DB.getJobById(jobId);
    if (!job) return;

    // Tech can only finalize jobs assigned to them
    if (Auth.isTech() && job.assignedTechId !== Auth.getUser()?.id) {
      showToast('You can only close jobs assigned to you', 'error');
      return;
    }

    // Admin/dispatcher can finalize any job
    if (!Auth.canEditAllJobs() && !Auth.isTech()) {
      showToast('Not authorized to close jobs', 'error');
      return;
    }

    const total     = parseFloat(document.getElementById('close-total')?.value) || 0;
    const parts     = parseFloat(document.getElementById('close-parts')?.value) || 0;
    const method    = document.getElementById('close-pay-method')?.value || 'cash';
    const taxOption = document.getElementById('close-tax-option')?.value || 'none';
    const closingDetails = document.getElementById('close-details')?.value?.trim() || '';
    const techPctRaw = document.getElementById('close-tech-pct')?.value;
    const techPct = (techPctRaw === '' || techPctRaw == null)
      ? (parseFloat(job.techPercent) || 0)
      : (parseFloat(techPctRaw) || 0);

    const settings = DB.getSettings();
    const tech = job.assignedTechId ? settings.technicians.find(t => t.id === job.assignedTechId) : null;

    // Lookup lead source percentage if not already set
    let contractorPct = parseFloat(job.contractorPct) || 0;
    let contractorName = job.contractorName || '';
    if (contractorPct === 0 && job.source && job.source !== 'my_lead') {
      const leadSource = settings.leadSources?.find(ls => ls.name === job.source);
      if (leadSource) {
        contractorPct = parseFloat(leadSource.contractorPercent) || 0;
        contractorName = leadSource.name || '';
      }
    }

    const calc = PayoutEngine.calculate({
      jobTotal: total, partsCost: parts,
      techPercent: techPct,
      contractorPct,
      taxOption,
      isSelfAssigned: job.isSelfAssigned,
      taxRateNY: settings.taxRateNY,
      taxRateNJ: settings.taxRateNJ,
    });

    const zelleMemo = tech ? PayoutEngine.generateZelleMemo({
      techName: tech.name,
      customerName: job.customerName,
      address: job.address,
      jobDate: job.scheduledDate ? _formatDate(job.scheduledDate) : '',
      techPayout: calc.techPayout,
      jobId: job.jobId,
    }) : '';

    // Tech can only update specific columns (enforce at client level AND database RLS)
    const updated = Auth.isTech()
      ? {
          ...job,
          scheduledDate: job.scheduledDate || _todayStr(), // a job closed with no date is today
          status:        'closed', // Tech closes to 'closed', admin marks as 'paid'
          jobTotal:      total,
          partsCost:     parts,
          taxOption,
          taxAmount:     calc.taxAmount,
          techPercent:   techPct,
          techPayout:    calc.techPayout,
          paymentMethod: method,
          closingDetails,
          // Tech CANNOT set: ownerPayout, contractorFee, ownerPct, zelleMemo, paidAt
        }
      : {
          ...job,
          scheduledDate: job.scheduledDate || _todayStr(), // a job closed with no date is today
          status:        'paid',
          jobTotal:      total,
          partsCost:     parts,
          taxOption,
          taxAmount:     calc.taxAmount,
          techPercent:   techPct,
          techPayout:    calc.techPayout,
          ownerPayout:   calc.ownerPayout,
          contractorFee: calc.contractorFee,
          contractorPct,
          contractorName,
          ownerPct:      100 - techPct - contractorPct,
          paymentMethod: method,
          paidAt:        new Date().toISOString(),
          zelleMemo,
          closingDetails,
        };

    DB.saveUndo(DB.getJobById(jobId));
    DB.saveJob(updated);
    SyncManager.queueJob(jobId);

    // Push to Google Sheets immediately, show result
    SyncManager.syncJob(updated).then(r => {
      if (r.success) showToast('Synced to Google Sheets', 'success');
      else showToast('Saved — Sheets sync pending (check Settings URL)', 'warning');
    }).catch(() => {});

    closeModal();

    // Update dashboard revenue in real-time
    renderDashboard();
    renderJobList();

    // Different success messages for tech vs admin
    if (Auth.isTech()) {
      showToast(`Job closed. Your earnings: ${_fmt(calc.techPayout)}`, 'success');
    } else {
      const _myTake = calc.isSelfAssigned
        ? calc.ownerPayout + calc.techPayout
        : calc.ownerPayout;
      showToast(calc.isSelfAssigned
        ? `Paid! Your take: ${_fmt(_myTake)}`
        : `Paid! On Point: ${_fmt(calc.ownerPayout)} · Tech: ${_fmt(calc.techPayout)}`,
        'success');
    }

    // Refresh detail view
    const container = document.getElementById('job-detail-content');
    const refreshed = DB.getJobById(jobId);
    if (container && refreshed) container.innerHTML = _buildJobDetailHTML(refreshed);

    // (Zelle memo auto-popup removed per user request — admin can still open
    // it manually from the job detail view if they want to send to the tech.)
  }

  // ══════════════════════════════════════════════════════════
  // LOST — every path asks WHY (one tap). 86 of the first 173 jobs were
  // lost with no reason recorded; the reasons list lives in Settings.
  // ══════════════════════════════════════════════════════════
  function markJobLost(jobId) {
    if (!Auth.canEditAllJobs()) { showToast('Not authorized', 'error'); return; }
    closeModal(); // the Close Job modal's "Lost" button lands here
    openLostSheet(jobId);
  }

  function openLostSheet(jobId) {
    if (!Auth.canEditAllJobs()) { showToast('Not authorized', 'error'); return; }
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }
    if (job.status === 'paid') { showToast('A paid job cannot be lost', 'warning'); return; }
    const ex = document.getElementById('dispatch-choice-overlay');
    if (ex) ex.remove();
    const reasons = Pipeline.lostReasons(DB.getSettings());
    let picked = job.lostReason || '';
    const ov = document.createElement('div');
    ov.id = 'dispatch-choice-overlay';
    ov.className = 'dispatch-choice-overlay';
    ov.addEventListener('click', (e) => { if (e.target === ov) ov.remove(); });
    const sheet = document.createElement('div');
    sheet.className = 'dispatch-choice-sheet';
    sheet.innerHTML =
      '<div class="dispatch-choice-handle"></div>' +
      '<div class="dispatch-choice-title">Lost — ' + _esc(job.customerName || '') + '</div>' +
      '<div class="dispatch-choice-sub">Why? One tap.</div>' +
      '<div class="reason-chips">' + reasons.map(r =>
        '<button type="button" class="reason-chip' + (r.id === picked ? ' selected' : '') + '" data-id="' + _esc(r.id) + '">' + _esc(r.name) + '</button>').join('') + '</div>' +
      '<textarea class="field-input lost-note" rows="2" placeholder="Anything worth remembering (optional)">' + _esc(job.lostNote || '') + '</textarea>' +
      '<button type="button" class="btn btn-danger btn-full lost-confirm">Mark Lost</button>' +
      '<button type="button" class="dispatch-choice-cancel">Cancel</button>';
    ov.appendChild(sheet);
    document.body.appendChild(ov);
    const confirmBtn = sheet.querySelector('.lost-confirm');
    confirmBtn.disabled = !picked;
    sheet.querySelectorAll('.reason-chip').forEach(b => b.addEventListener('click', () => {
      picked = b.dataset.id;
      sheet.querySelectorAll('.reason-chip').forEach(x => x.classList.toggle('selected', x === b));
      confirmBtn.disabled = false;
    }));
    sheet.querySelector('.dispatch-choice-cancel').addEventListener('click', () => ov.remove());
    confirmBtn.addEventListener('click', () => {
      if (!picked) return;
      const note = sheet.querySelector('.lost-note').value.trim();
      ov.remove();
      _applyLost(jobId, picked, note);
    });
  }

  function _applyLost(jobId, reasonId, note) {
    const job = DB.getJobById(jobId);
    if (!job) return;
    if (job.status === 'paid') { showToast('A paid job cannot be lost', 'warning'); return; }
    DB.saveJob({ ...job, status: 'lost', lostReason: reasonId || 'other', lostNote: note || '', lostAt: new Date().toISOString() });
    SyncManager.queueJob(jobId);
    showToast('Marked lost · ' + Pipeline.reasonName(reasonId || 'other', DB.getSettings()), 'info');
    _refreshAfterJobChange(jobId);
  }

  // Re-render whatever is on screen after a job changed (detail, list, board, home).
  function _refreshAfterJobChange(jobId) {
    try {
      if (_state.currentView === 'job-detail' && _state.currentJobId === jobId) {
        const container = document.getElementById('job-detail-content');
        const refreshed = DB.getJobById(jobId);
        if (container && refreshed) container.innerHTML = _buildJobDetailHTML(refreshed);
      }
      if (_state.currentView === 'jobs') { if (_jobsViewMode === 'kanban') renderKanban(); else renderJobList(); }
      if (_state.currentView === 'dashboard') renderDashboard();
      if (_state.currentView === 'calendar') renderCalendar();
      if (_state.currentView === 'balance') renderReportsDashboard();
    } catch (e) { console.warn('[refresh]', e); }
  }

  // ── DISPATCH STAMP ─────────────────────────────────────────
  // Every dispatch path (detail button, job card, Pointy, daily schedule) records
  // that the job went out, and to whom. Open jobs only; re-stamps if the tech changed.
  function _stampDispatched(jobId) {
    const job = DB.getJobById(jobId);
    if (!job || !Pipeline.isOpen(job)) return;
    const to = job.assignedTechName || '';
    if (job.dispatchedAt && job.dispatchedTo === to) return;
    DB.saveJob({ ...job, dispatchedAt: new Date().toISOString(), dispatchedTo: to });
    _refreshAfterJobChange(jobId);
  }

  // ── JOB TYPE ───────────────────────────────────────────────
  function _typeChipsHTML(selectedId) {
    return Pipeline.jobTypes(DB.getSettings()).map(t =>
      `<button type="button" class="type-chip${t.id === selectedId ? ' selected' : ''}" onclick="App._selectJobType('${_esc(t.id)}')">${_esc(t.name)}</button>`).join('');
  }
  function _renderTypeChips(selectedId) {
    const el = document.getElementById('f-jobtype');
    if (el) el.innerHTML = _typeChipsHTML(selectedId || '');
  }
  function _selectJobType(id) {
    const cur = _state.newJobDraft.jobType;
    _state.newJobDraft.jobType = (cur === id) ? '' : id;   // tap again to clear
    _state.newJobDraft.jobTypeManual = !!_state.newJobDraft.jobType;
    _renderTypeChips(_state.newJobDraft.jobType);
  }
  // Guess the type from the description until the user picks one by hand.
  function onDescInput() {
    if (_state.newJobDraft.jobTypeManual) return;
    const guess = Pipeline.guessType(document.getElementById('f-description')?.value || '');
    if (guess !== _state.newJobDraft.jobType) { _state.newJobDraft.jobType = guess; _renderTypeChips(guess); }
  }
  // From the job detail: set how the customer found us.
  function setLeadChannel(jobId, channel) {
    if (!Auth.canEditAllJobs()) { showToast('Not authorized', 'error'); return; }
    const job = DB.getJobById(jobId);
    if (!job) return;
    DB.saveJob({ ...job, leadChannel: channel || '' });
    SyncManager.queueJob(jobId);
    showToast(channel ? 'Found us on: ' + channel : 'Cleared', 'success');
    _refreshAfterJobChange(jobId);
  }

  // From the job detail: change the type in place.
  function setJobType(jobId, typeId) {
    if (!Auth.canEditAllJobs()) { showToast('Not authorized', 'error'); return; }
    const job = DB.getJobById(jobId);
    if (!job) return;
    DB.saveJob({ ...job, jobType: typeId || '' });
    SyncManager.queueJob(jobId);
    showToast(typeId ? 'Type: ' + Pipeline.typeName(typeId, DB.getSettings()) : 'Type cleared', 'success');
    _refreshAfterJobChange(jobId);
  }

  // ── FUNNEL STRIP (job detail hero) ─────────────────────────
  // Lead → Booked → Dispatched → Done, with Estimate / Lost as the side exits they are.
  function _stageStripHTML(job) {
    const settings = DB.getSettings();
    const stage = Pipeline.stageOf(job);
    const main = ['lead', 'booked', 'dispatched', 'done'];
    const idx = main.indexOf(stage);
    const steps = main.map((id, i) => {
      const cls = idx >= 0 ? (i < idx ? 'done' : i === idx ? 'on' : '') : (i <= 1 && (stage === 'estimate' || stage === 'lost') && (job.scheduledDate || i === 0) ? 'done' : '');
      return `<span class="stage-step ${cls}">${id === 'lead' ? 'Lead' : Pipeline.stageLabel(id)}</span>`;
    }).join('<span class="stage-arrow">&rsaquo;</span>');
    let side = '';
    if (stage === 'estimate') side = '<span class="stage-side stage-side-est">Estimate — waiting on the customer</span>';
    if (stage === 'lost') side = `<span class="stage-side stage-side-lost">Lost${job.lostReason ? ' · ' + _esc(Pipeline.reasonName(job.lostReason, settings)) : ''}${job.lostNote ? ' — ' + _esc(job.lostNote) : ''}</span>`;
    const overdue = Pipeline.isOverdue(job, _todayStr()) ? '<span class="stage-side stage-side-overdue">&#9888; Overdue — close it or mark it lost</span>' : '';
    const disp = job.dispatchedAt ? `<span class="stage-meta">Sent to tech ${_esc(_formatWhen(job.dispatchedAt))}${job.dispatchedTo ? ' &rarr; ' + _esc(job.dispatchedTo) : ''}</span>` : '';
    return `<div class="stage-strip">${steps}</div>${side}${overdue}${disp}`;
  }
  function _formatWhen(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  // ══════════════════════════════════════════════════════════
  // ZELLE DEEP LINK (customer payment request)
  function openZelleRequest(jobId) {
    const job = DB.getJobById(jobId);
    if (!job) return;
    const amount = parseFloat(job.jobTotal) || parseFloat(job.estimatedTotal) || 0;
    if (!amount) { showToast('No amount set on this job', 'warning'); return; }

    const settings = DB.getSettings();
    const ownerZelle = settings.ownerZelle || '';
    const dateStr = job.scheduledDate
      ? new Date(job.scheduledDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      : '';
    const service = (job.description || 'Service').substring(0, 40);
    const memo = `On Point Pro Doors${dateStr ? ' · ' + dateStr : ''} · ${service}`;
    const zelleUrl = `zelle://send?amount=${amount.toFixed(2)}&memo=${encodeURIComponent(memo)}`;
    const amtStr = `$${amount.toFixed(2)}`;

    const body = document.getElementById('modal-zelle-body');
    if (!body) return;

    body.innerHTML = `
      <div style="text-align:center;margin-bottom:16px">
        <div style="font-size:32px;font-weight:800;color:var(--color-text)">${amtStr}</div>
        <div style="font-size:13px;color:var(--color-text-muted);margin-top:2px">${_esc(memo)}</div>
      </div>
      <a href="${zelleUrl}" class="btn btn-primary btn-full" style="background:#6D1ED4;border-color:#6D1ED4;margin-bottom:10px;display:flex;align-items:center;justify-content:center;gap:8px;text-decoration:none"
         onclick="setTimeout(()=>App._checkZelleFallback('${jobId}'),2500)">
        &#128178; Open Zelle App
      </a>
      <div id="zelle-fallback-${jobId}" class="hidden" style="background:var(--color-surface-raised);border-radius:12px;padding:14px;margin-top:4px">
        <div style="font-size:13px;font-weight:600;color:var(--color-text);margin-bottom:10px">Zelle app didn&#39;t open? Send manually:</div>
        <div style="display:flex;gap:8px;margin-bottom:8px">
          <div style="flex:1">
            <div style="font-size:11px;color:var(--color-text-muted);margin-bottom:2px">Zelle Handle</div>
            <div style="font-size:14px;font-weight:600;color:var(--color-text);font-family:monospace">${_esc(ownerZelle || 'Not set — add in Settings')}</div>
          </div>
          ${ownerZelle ? `<button class="btn btn-secondary" style="padding:0 12px;align-self:flex-end"
            onclick="navigator.clipboard.writeText(this.dataset.v).then(()=>showToast('Handle copied','success'))"
            data-v="${_esc(ownerZelle)}">Copy</button>` : ''}
        </div>
        <div style="display:flex;gap:8px">
          <div style="flex:1">
            <div style="font-size:11px;color:var(--color-text-muted);margin-bottom:2px">Amount</div>
            <div style="font-size:18px;font-weight:700;color:var(--color-text)">${amtStr}</div>
          </div>
          <button class="btn btn-secondary" style="padding:0 12px;align-self:flex-end"
            onclick="navigator.clipboard.writeText(this.dataset.v).then(()=>showToast('Amount copied','success'))"
            data-v="${_esc(amount.toFixed(2))}">Copy</button>
        </div>
      </div>
    `;

    showModal('modal-zelle');
  }

  function _checkZelleFallback(jobId) {
    const el = document.getElementById(`zelle-fallback-${jobId}`);
    if (el) el.classList.remove('hidden');
  }

  // ZELLE MEMO
  // ══════════════════════════════════════════════════════════

  function showZelleMemo(jobId) {
    if (!Auth.canSeeZelleMemo()) return;
    const job = DB.getJobById(jobId);
    if (!job) return;

    const settings = DB.getSettings();
    const tech = job.assignedTechId ? settings.technicians.find(t => t.id === job.assignedTechId) : null;
    const memo = job.zelleMemo || '';

    const _zelleWaPhone = _cleanPhoneForWA(job.phone) || '';
    const waHref = _waUrl(_zelleWaPhone, _buildWhatsAppJobText(job));

    const body = document.getElementById('modal-zelle-body');
    body.innerHTML = `
      <div style="font-size:12px;font-weight:700;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px">
        Memo for ${tech ? _esc(tech.name) : 'Tech'}
      </div>
      <div class="zelle-memo-box" style="white-space:pre-wrap;user-select:all">${_esc(memo)}</div>
      <div style="display:flex;gap:8px;margin-top:16px">
        <button class="btn btn-primary" style="flex:1" onclick="App._copyZelleMemo('${jobId}')">
          &#128203; Copy Memo
        </button>
        <a href="${waHref}" class="btn btn-secondary" style="flex:1;text-align:center;text-decoration:none;display:flex;align-items:center;justify-content:center;gap:6px">
          &#128196; Receipt
        </a>
      </div>
    `;

    showModal('modal-zelle');
  }

  function _copyZelleMemo(jobId) {
    const job = DB.getJobById(jobId);
    if (!job || !job.zelleMemo) return;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(job.zelleMemo)
        .then(() => showToast('Copied to clipboard', 'success'))
        .catch(() => showToast('Could not copy', 'error'));
    } else {
      showToast('Long-press to copy', 'info');
    }
  }

  // ══════════════════════════════════════════════════════════
  // EDIT JOB MODAL (inline edit on detail view)
  // ══════════════════════════════════════════════════════════

  function showEditJobModal(jobId) {
    console.log('[EditJob] ▶▶▶ showEditJobModal CALLED - jobId:', jobId);
    if (!Auth.canEditAllJobs()) {
      showToast('Not authorized to edit jobs', 'error');
      return;
    }
    const job = DB.getJobById(jobId);
    if (!job) return;
    console.log('[EditJob] ▶▶▶ Opening modal for job:', job.customerName, 'status:', job.status, 'assignedTechId:', job.assignedTechId);

    const settings = DB.getSettings();
    const isPaid = job.status === 'paid';
    const isDispatcher = Auth.isDispatcher();

    // Build modal using close-job modal slot (reuse)
    const body = document.getElementById('modal-close-job-body');
    const titleEl = document.querySelector('#modal-close-job .modal-title');
    if (titleEl) titleEl.textContent = 'Edit Job';

    body.innerHTML = `
      ${isPaid ? `<div style="padding:8px;background:var(--color-warning-bg);color:var(--color-warning);border-radius:6px;margin-bottom:12px;font-size:13px">⚠️ Paid job — financials will recalculate when you save</div>` : ''}
      <div class="field-group">
        <label class="field-label">Customer Name</label>
        <input type="text" id="edit-name" class="field-input" value="${_esc(job.customerName || '')}" ${isPaid ? 'disabled' : ''}>
      </div>
      <div class="field-group">
        <label class="field-label">Phone</label>
        <input type="tel" id="edit-phone" class="field-input" value="${_esc(job.phone || '')}" ${isPaid ? 'disabled' : ''}>
      </div>
      <div class="field-group">
        <label class="field-label">Address</label>
        <input type="text" id="edit-address" class="field-input" value="${_esc(job.address || '')}" ${isPaid ? 'disabled' : ''}>
      </div>
      <div class="field-row">
        <div class="field-group" style="flex:2">
          <label class="field-label">City</label>
          <input type="text" id="edit-city" class="field-input" value="${_esc(job.city || '')}" ${isPaid ? 'disabled' : ''}>
        </div>
        <div class="field-group" style="flex:1">
          <label class="field-label">State</label>
          <select id="edit-state" class="field-input" ${isPaid ? 'disabled' : ''}>
            ${['AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'].map(s => `<option value="${s}" ${(job.state||'NY')===s?'selected':''}>${s}</option>`).join('')}
          </select>
        </div>
        <div class="field-group" style="flex:1">
          <label class="field-label">ZIP</label>
          <input type="text" id="edit-zip" class="field-input" value="${_esc(job.zip || '')}" maxlength="5" ${isPaid ? 'disabled' : ''}>
        </div>
      </div>
      <div class="field-row">
        <div class="field-group" style="flex:1">
          <label class="field-label">Date</label>
          <input type="date" id="edit-date" class="field-input" value="${job.scheduledDate || ''}">
        </div>
        <div class="field-group" style="flex:1">
          <label class="field-label">Time Window</label>
          <div style="display:flex;gap:6px;align-items:center">
            <select id="edit-time-from" class="field-input" style="flex:1" ${isPaid ? 'disabled' : ''} onchange="App._editSyncTimeWindow()">
              ${_buildHourOptions(_parseHourFromWindow(job.scheduledTime, 'from'))}
            </select>
            <span style="color:var(--color-text-muted);font-weight:600">–</span>
            <select id="edit-time-to" class="field-input" style="flex:1" ${isPaid ? 'disabled' : ''} onchange="App._editSyncTimeWindow()">
              ${_buildHourOptions(_parseHourFromWindow(job.scheduledTime, 'to'))}
            </select>
          </div>
          <input type="hidden" id="edit-time" value="${job.scheduledTime || ''}">
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">Description</label>
        <textarea id="edit-desc" class="field-input field-textarea" rows="2" ${isPaid ? 'disabled' : ''}>${_esc(job.description || '')}</textarea>
      </div>
      <div class="field-group">
        <label class="field-label">Notes</label>
        <textarea id="edit-notes" class="field-input field-textarea" rows="2" ${isPaid ? 'disabled' : ''}>${_esc(job.notes || '')}</textarea>
      </div>
      <div class="field-group">
        <label class="field-label">Job Type</label>
        <select id="edit-jobtype" class="field-input">
          <option value="">— pick —</option>
          ${Pipeline.jobTypes(settings).map(t => `<option value="${_esc(t.id)}" ${job.jobType === t.id ? 'selected' : ''}>${_esc(t.name)}</option>`).join('')}
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">How did they find us?</label>
        <select id="edit-channel" class="field-input">${_channelOpts(job.leadChannel)}</select>
      </div>
      ${isDispatcher ? '' : `
      <div class="field-group">
        <label class="field-label">Company</label>
        <select id="edit-lead-source" class="field-input">
          <option value="my_lead" ${job.source === 'my_lead' ? 'selected' : ''}>My Lead</option>
          ${settings.leadSources.map(ls => `<option value="${_esc(ls.name)}" ${job.source === ls.name ? 'selected' : ''}>${_esc(ls.name)}</option>`).join('')}
        </select>
      </div>
      `}
      <div class="field-group">
        <label class="field-label">Assign Technician</label>
        <select id="edit-tech-id" class="field-input" onchange="App._editAutoFillPayout(this)">
          <option value="">No Tech Assigned</option>
          ${settings.technicians.map(t => `<option value="${t.id}" data-pct="${t.percent || 0}" ${job.assignedTechId === t.id ? 'selected' : ''}>${t.name}</option>`).join('')}
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">Tech Payout %</label>
        <input type="number" id="edit-tech-pct" class="field-input" value="${job.techPercent || 0}" min="0" max="100" step="0.1">
      </div>
      ${isPaid ? `
      <div class="field-group">
        <label class="field-label">Job Total</label>
        <div class="currency-input">
          <span class="currency-symbol">$</span>
          <input type="number" id="edit-job-total" class="field-input currency-field" placeholder="0.00" step="0.01" min="0" value="${job.jobTotal || ''}">
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">Parts / Materials Cost</label>
        <div class="currency-input">
          <span class="currency-symbol">$</span>
          <input type="number" id="edit-parts-cost" class="field-input currency-field" placeholder="0.00" step="0.01" min="0" value="${job.partsCost || ''}">
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">Tax</label>
        <div class="payment-methods" id="edit-tax-picker">
          <button class="pay-btn ${!job.taxOption||job.taxOption==='none'?'active':''}" data-tax="none" onclick="App._editTaxSelect(this)">No Tax</button>
          <button class="pay-btn ${job.taxOption==='ny'?'active':''}" data-tax="ny" onclick="App._editTaxSelect(this)">NY Tax</button>
          <button class="pay-btn ${job.taxOption==='nj'?'active':''}" data-tax="nj" onclick="App._editTaxSelect(this)">NJ Tax</button>
        </div>
        <input type="hidden" id="edit-tax-option" value="${job.taxOption||'none'}">
      </div>
      <div class="field-group">
        <label class="field-label">Payment Method</label>
        <div class="payment-methods" id="edit-pay-methods">
          <button class="pay-btn ${job.paymentMethod==='cash'  ?'active':''}" data-method="cash"  onclick="App._editSelectPay(this)">Cash</button>
          <button class="pay-btn ${job.paymentMethod==='zelle' ?'active':''}" data-method="zelle" onclick="App._editSelectPay(this)">Zelle</button>
          <button class="pay-btn ${job.paymentMethod==='check' ?'active':''}" data-method="check" onclick="App._editSelectPay(this)">Check</button>
          <button class="pay-btn ${job.paymentMethod==='card'  ?'active':''}" data-method="card"  onclick="App._editSelectPay(this)">Card</button>
        </div>
        <input type="hidden" id="edit-pay-method" value="${job.paymentMethod || 'cash'}">
      </div>
      <div class="field-group">
        <label class="field-label">Closing Details</label>
        <textarea id="edit-closing-details" class="field-input field-textarea" rows="3">${_esc(job.closingDetails || '')}</textarea>
      </div>
      ` : ''}
      <div style="display:flex;gap:8px;margin-top:8px">
        <button class="btn btn-secondary" style="flex:1" onclick="App.closeModal()">Cancel</button>
        <button class="btn btn-primary" style="flex:1" onclick="App._saveEditedJob('${jobId}')">Save Changes</button>
      </div>
    `;

    showModal('modal-close-job');
  }

  function _saveEditedJob(jobId) {
    console.log('[EditJob] 🔥🔥🔥 _saveEditedJob CALLED - jobId:', jobId);
    console.log('[EditJob] 🔥🔥🔥 This log should appear FIRST if Save button clicked');
    if (!Auth.canEditAllJobs()) {
      showToast('Not authorized to edit jobs', 'error');
      return;
    }
    const job = DB.getJobById(jobId);
    if (!job) return;

    const settings = DB.getSettings();
    const techId = document.getElementById('edit-tech-id')?.value || null;
    const tech = techId ? settings.technicians.find(t => t.id === techId) : null;

    console.log('[EditJob] ═══ SAVING TECH ASSIGNMENT ═══');
    console.log('[EditJob] Job ID:', jobId);
    console.log('[EditJob] Selected techId from dropdown:', techId);
    console.log('[EditJob] Found tech:', tech);
    console.log('[EditJob] Job status:', job.status);
    console.log('[EditJob] Old assignedTechId:', job.assignedTechId);

    // Dispatchers cannot change lead source
    const isDispatcher = Auth.isDispatcher();
    const newLeadSource = isDispatcher ? job.source : (document.getElementById('edit-lead-source')?.value || job.source);

    // For paid jobs, allow tech assignment, lead source, and date changes
    const newDate = document.getElementById('edit-date')?.value;
    console.log('[EditJob] Date field value:', newDate, 'Old date:', job.scheduledDate);

    // Tech % — accept explicit 0 (parseFloat handles empty as NaN → fallback)
    const techPctRawEdit = document.getElementById('edit-tech-pct')?.value;
    const techPctEdit = (techPctRawEdit === '' || techPctRawEdit == null || !Number.isFinite(parseFloat(techPctRawEdit)))
      ? (parseFloat(job.techPercent) || 0)
      : parseFloat(techPctRawEdit);

    let updated;
    if (job.status === 'paid') {
      // Paid path — recalc payouts so % changes propagate to financials
      const newJobTotal  = parseFloat(document.getElementById('edit-job-total')?.value)  || job.jobTotal  || 0;
      const newPartsCost = parseFloat(document.getElementById('edit-parts-cost')?.value) || job.partsCost || 0;
      const newTaxOption = document.getElementById('edit-tax-option')?.value || job.taxOption || 'none';
      const newPayMethod = document.getElementById('edit-pay-method')?.value || job.paymentMethod || 'cash';

      // Resolve contractor % from current source (lookup if not locked in)
      let contractorPctEdit = parseFloat(job.contractorPct) || 0;
      let contractorNameEdit = job.contractorName || '';
      const sourceChanged = newLeadSource !== job.source;
      if ((contractorPctEdit === 0 || sourceChanged) && newLeadSource && newLeadSource !== 'my_lead') {
        const ls = settings.leadSources?.find(l => l.name === newLeadSource);
        if (ls) {
          contractorPctEdit  = parseFloat(ls.contractorPercent) || 0;
          contractorNameEdit = ls.name || '';
        } else {
          contractorPctEdit  = 0;
          contractorNameEdit = '';
        }
      } else if (newLeadSource === 'my_lead') {
        contractorPctEdit  = 0;
        contractorNameEdit = '';
      }

      const recalc = PayoutEngine.calculate({
        jobTotal: newJobTotal,
        partsCost: newPartsCost,
        techPercent: techPctEdit,
        contractorPct: contractorPctEdit,
        taxOption: newTaxOption,
        isSelfAssigned: tech ? tech.isOwner : false,
        taxRateNY: settings.taxRateNY,
        taxRateNJ: settings.taxRateNJ,
      });

      updated = {
        ...job,
        source:           newLeadSource,
        scheduledDate:    newDate || job.scheduledDate,
        assignedTechId:   techId,
        assignedTechName: tech ? tech.name : '',
        isSelfAssigned:   tech ? tech.isOwner : false,
        closingDetails:   document.getElementById('edit-closing-details')?.value?.trim() || job.closingDetails,
        jobType:          document.getElementById('edit-jobtype')?.value ?? job.jobType,
        leadChannel:      document.getElementById('edit-channel')?.value ?? job.leadChannel,
        jobTotal:         newJobTotal,
        partsCost:        newPartsCost,
        taxOption:        newTaxOption,
        paymentMethod:    newPayMethod,
        techPercent:      techPctEdit,
        techPayout:       recalc.techPayout,
        ownerPayout:      recalc.ownerPayout,
        contractorFee:    recalc.contractorFee,
        contractorPct:    contractorPctEdit,
        contractorName:   contractorNameEdit,
        ownerPct:         100 - techPctEdit - contractorPctEdit,
        taxAmount:        recalc.taxAmount,
      };
    } else {
      updated = {
        ...job,
        customerName:     document.getElementById('edit-name')?.value?.trim()    || job.customerName,
        phone:            document.getElementById('edit-phone')?.value?.trim()   || job.phone,
        address:          document.getElementById('edit-address')?.value?.trim() || job.address,
        city:             document.getElementById('edit-city')?.value?.trim()    || job.city,
        state:            document.getElementById('edit-state')?.value           || job.state,
        zip:              document.getElementById('edit-zip')?.value?.trim()     || job.zip,
        scheduledDate:    document.getElementById('edit-date')?.value            || job.scheduledDate,
        scheduledTime:    document.getElementById('edit-time')?.value            || job.scheduledTime,
        description:      document.getElementById('edit-desc')?.value?.trim()    || job.description,
        notes:            document.getElementById('edit-notes')?.value?.trim()   || job.notes,
        jobType:          document.getElementById('edit-jobtype')?.value ?? job.jobType,
        leadChannel:      document.getElementById('edit-channel')?.value ?? job.leadChannel,
        source:           newLeadSource,
        techPercent:      techPctEdit,
        assignedTechId:   techId,
        assignedTechName: tech ? tech.name : '',
        isSelfAssigned:   tech ? tech.isOwner : false,
      };
    }

    console.log('[EditJob] Updated job object:', {
      assignedTechId: updated.assignedTechId,
      assignedTechName: updated.assignedTechName,
      isSelfAssigned: updated.isSelfAssigned
    });

    // Snapshot pre-edit state so user can undo within 15 s
    const snapshot = { ...job };
    DB.saveJob(updated);
    SyncManager.queueJob(jobId);
    closeModal();
    showEditUndoToast(snapshot);

    // Refresh detail
    const container = document.getElementById('job-detail-content');
    const refreshed = DB.getJobById(jobId);
    if (container && refreshed) container.innerHTML = _buildJobDetailHTML(refreshed);
  }

  // Toast with Undo button — restores pre-edit snapshot if clicked within window.
  function showEditUndoToast(snapshot) {
    const t = document.getElementById('toast');
    if (!t) { showToast('Job updated', 'success'); return; }
    t.innerHTML = `Job updated · <span style="text-decoration:underline;cursor:pointer;font-weight:700" id="undo-edit-btn">Undo</span>`;
    t.className = 'toast toast-success show';
    let restored = false;
    const undoBtn = document.getElementById('undo-edit-btn');
    if (undoBtn) {
      undoBtn.onclick = async () => {
        if (restored) return;
        restored = true;
        await DB.saveJob(snapshot);
        SyncManager.queueJob(snapshot.jobId);
        const cont = document.getElementById('job-detail-content');
        const r = DB.getJobById(snapshot.jobId);
        if (cont && r) cont.innerHTML = _buildJobDetailHTML(r);
        renderDashboard();
        renderJobList();
        showToast('Edit undone', 'info');
      };
    }
    setTimeout(() => { if (!restored) t.classList.remove('show'); }, 8000);
  }

  // ══════════════════════════════════════════════════════════
  // DELETE JOB
  // ══════════════════════════════════════════════════════════

  function confirmDeleteJob(jobId) {
    if (!Auth.isAdmin()) {
      showToast('Only admins can delete jobs', 'error');
      return;
    }
    const job = DB.getJobById(jobId);
    if (!job) return;
    showConfirm({
      icon:    '&#128465;',
      title:   'Delete Job?',
      message: `Delete job for ${job.customerName || 'this customer'}? This cannot be undone.`,
      okLabel: 'Delete',
      onOk:    () => _deleteJob(jobId),
    });
  }

  function _deleteJob(jobId) {
    if (!Auth.isAdmin()) return; // second guard
    const job = DB.getJobById(jobId);
    DB.saveUndo(job);
    DB.deleteJob(jobId);
    showToast('Job deleted', 'success');
    navigate('jobs');
  }

  // ══════════════════════════════════════════════════════════
  // CALENDAR
  // ══════════════════════════════════════════════════════════

  // ── Month picker: tap the date → grid with job counts → tap a day to jump ──
  let _calPickerMonth = null;

  function openCalendarPicker() {
    _calPickerMonth = new Date(_state.calendarDate.getFullYear(), _state.calendarDate.getMonth(), 1);
    const ex = document.getElementById('cal-picker-overlay');
    if (ex) ex.remove();
    const ov = document.createElement('div');
    ov.id = 'cal-picker-overlay';
    ov.className = 'cal-picker-overlay';
    ov.addEventListener('click', (e) => { if (e.target === ov) ov.remove(); });
    ov.innerHTML = '<div class="cal-picker-sheet" id="cal-picker-sheet"></div>';
    document.body.appendChild(ov);
    _renderCalendarPicker();
  }

  function calendarPickerShiftMonth(delta) {
    if (!_calPickerMonth) return;
    _calPickerMonth = new Date(_calPickerMonth.getFullYear(), _calPickerMonth.getMonth() + delta, 1);
    _renderCalendarPicker();
  }

  function _renderCalendarPicker() {
    const sheet = document.getElementById('cal-picker-sheet');
    if (!sheet || !_calPickerMonth) return;
    const y = _calPickerMonth.getFullYear();
    const m = _calPickerMonth.getMonth();
    const first = new Date(y, m, 1);
    const startDow = first.getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const todayStr = _todayStr();
    const selD = _state.calendarDate;
    const selStr = `${selD.getFullYear()}-${String(selD.getMonth()+1).padStart(2,'0')}-${String(selD.getDate()).padStart(2,'0')}`;

    // count jobs per day for this month
    const counts = {};
    (DB.getJobs() || []).forEach(j => {
      if (!j.scheduledDate) return;
      if (_state.calendarTechFilter && j.assignedTechId !== _state.calendarTechFilter) return;
      if (j.status === 'lost') return;
      counts[j.scheduledDate] = (counts[j.scheduledDate] || 0) + 1;
    });

    const monthName = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    let cells = '';
    for (let i = 0; i < startDow; i++) cells += '<div class="cal-cell cal-cell-empty"></div>';
    for (let d = 1; d <= daysInMonth; d++) {
      const ds = `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      const n = counts[ds] || 0;
      const cls = ['cal-cell'];
      if (ds === todayStr) cls.push('cal-today');
      if (ds === selStr) cls.push('cal-selected');
      cells += `<button class="${cls.join(' ')}" onclick="App.calendarPickDay('${ds}')">`
             + `<span class="cal-day-num">${d}</span>`
             + (n ? `<span class="cal-day-count">${n}</span>` : '<span class="cal-day-count cal-day-count-empty"></span>')
             + `</button>`;
    }

    sheet.innerHTML =
      '<div class="cal-picker-handle"></div>'
      + '<div class="cal-picker-head">'
      +   '<button class="cal-picker-arrow" onclick="App.calendarPickerShiftMonth(-1)">&#8249;</button>'
      +   '<div class="cal-picker-month">' + monthName + '</div>'
      +   '<button class="cal-picker-arrow" onclick="App.calendarPickerShiftMonth(1)">&#8250;</button>'
      + '</div>'
      + '<div class="cal-dow">' + ['S','M','T','W','T','F','S'].map(x => '<div>' + x + '</div>').join('') + '</div>'
      + '<div class="cal-grid">' + cells + '</div>'
      + '<button class="cal-picker-today" onclick="App.calendarPickDay(\'' + todayStr + '\')">Jump to Today</button>';
  }

  function calendarPickDay(dateStr) {
    const parts = String(dateStr).split('-').map(Number);
    if (parts.length === 3) {
      _state.calendarDate = new Date(parts[0], parts[1] - 1, parts[2]);
      renderCalendar();
    }
    const ov = document.getElementById('cal-picker-overlay');
    if (ov) ov.remove();
  }

  function renderCalendar() {
    const d = _state.calendarDate;
    const dateStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;

    // Update header date
    const label = document.getElementById('cal-date-label');
    const today = _todayStr();
    if (label) {
      const isToday = dateStr === today;
      label.textContent = isToday ? 'Today — ' + _formatDateLong(d) : _formatDateLong(d);
    }

    let jobs = DB.getJobsByDate(dateStr);
    const settings = DB.getSettings();
    const container = document.getElementById('calendar-content');

    // Estimates whose reminder day is today — office tasks, not dispatched work,
    // so they render in their own block and are never counted as jobs.
    // Deliberately not tech-filtered: a follow-up you can't see is not a reminder.
    const followUps = DB.getJobs().filter(j =>
      j.status === 'follow_up' && _followUpDay(j) === dateStr
    );
    const followUpIds = new Set(followUps.map(j => j.jobId));
    jobs = jobs.filter(j => !followUpIds.has(j.jobId));

    // Populate tech filter dropdown
    _populateCalendarTechFilter();

    // Apply tech filter
    if (_state.calendarTechFilter) {
      jobs = jobs.filter(j => j.assignedTechId === _state.calendarTechFilter);
    }

    if (jobs.length === 0 && followUps.length === 0) {
      container.innerHTML = `<div class="empty-state">
        <div class="empty-icon">&#128197;</div>
        <div class="empty-title">No jobs scheduled</div>
        <div class="empty-sub">This day is clear</div>
      </div>`;
      return;
    }

    // Group jobs by tech
    const byTech = {};
    jobs.forEach(j => {
      const key = j.assignedTechId || '__unassigned__';
      if (!byTech[key]) byTech[key] = [];
      byTech[key].push(j);
    });

    // Sort jobs within each tech by time
    Object.values(byTech).forEach(arr => arr.sort((a,b) => (a.scheduledTime||'').localeCompare(b.scheduledTime||'')));

    let html = '';

    if (followUps.length) {
      const fuRows = followUps.map(f => {
        const amt = parseFloat(f.estimatedTotal) || 0;
        const det = (f.notes || '').trim().replace(/\s+/g, ' ');
        return `
          <div class="cal-job-row" onclick="App.openJobDetail('${f.jobId}')">
            <div class="cal-job-time">&#128276;</div>
            <div class="cal-job-info">
              <div class="cal-job-name">${_esc(f.customerName || 'Unknown')}</div>
              <div class="cal-job-addr">${amt ? '$' + amt.toFixed(2) + ' estimate' : 'Estimate'}</div>
              ${det ? `<div class="cal-job-summary">${_esc(det.slice(0,110))}${det.length>110?'…':''}</div>` : ''}
            </div>
            <span class="status-badge sb-follow_up" style="font-size:10px">Follow-Up</span>
          </div>`;
      }).join('');

      html += `
        <div class="cal-tech-block">
          <div class="cal-tech-header">
            <div class="cal-tech-avatar" style="background:#f59e0b">&#128276;</div>
            <div class="cal-tech-name">Follow-Ups</div>
            <div class="cal-tech-count">${followUps.length} estimate${followUps.length!==1?'s':''}</div>
          </div>
          ${fuRows}
        </div>
      `;
    }

    for (const [techId, techJobs] of Object.entries(byTech)) {
      const tech = techId !== '__unassigned__'
        ? settings.technicians.find(t => t.id === techId)
        : null;

      // Detect conflicts
      const conflicts = _detectConflicts(techJobs);

      const rows = techJobs.map((job, i) => {
        const conflictWarn = conflicts.includes(i)
          ? `<div class="cal-conflict-warn">&#9888; Time conflict detected</div>` : '';

        const calSummaryRaw = (job.description || job.notes || job.closingDetails || '').trim();
        const calSummary = calSummaryRaw
          ? `<div class="cal-job-summary">${_esc(calSummaryRaw.replace(/\s+/g, ' ').slice(0, 110))}${calSummaryRaw.length > 110 ? '…' : ''}</div>`
          : '';

        return `${conflictWarn}
          <div class="cal-job-row" onclick="App.openJobDetail('${job.jobId}')">
            <div class="cal-job-time">${job.scheduledTime ? _formatTime(job.scheduledTime) : 'TBD'}</div>
            <div class="cal-job-info">
              <div class="cal-job-name">${_esc(job.customerName || 'Unknown')}</div>
              <div class="cal-job-addr">${_esc(job.address || '')}${job.zip ? ' '+job.zip : ''}</div>
              ${calSummary}
            </div>
            <span class="status-badge ${{new:'sb-new',scheduled:'sb-scheduled',in_progress:'sb-inprogress',closed:'sb-closed',paid:'sb-paid',lost:'sb-lost'}[job.status]||'sb-new'}" style="font-size:10px">${{new:'New',scheduled:'Sched',in_progress:'Active',closed:'Done',paid:'Paid',lost:'Lost'}[job.status]||''}</span>
          </div>`;
      }).join('');

      html += `
        <div class="cal-tech-block">
          <div class="cal-tech-header">
            <div class="cal-tech-avatar" style="background:${tech?.color||'#64748B'}">${tech ? _initials(tech.name) : '?'}</div>
            <div class="cal-tech-name">${tech ? _esc(tech.name) : 'Unassigned'}</div>
            <div class="cal-tech-count">${techJobs.length} job${techJobs.length!==1?'s':''}</div>
            ${tech ? `<button class="btn-icon" onclick="App.dispatchTechSchedule('${techId}', '${dateStr}')" title="Send WhatsApp dispatch">&#128196;</button>` : ''}
          </div>
          ${rows}
        </div>
      `;
    }

    container.innerHTML = html;
  }

  function _detectConflicts(jobs) {
    const conflictIdxs = [];
    for (let i = 0; i < jobs.length - 1; i++) {
      const a = jobs[i];
      const b = jobs[i+1];
      if (!a.scheduledTime || !b.scheduledTime) continue;
      const [ah, am] = a.scheduledTime.split(':').map(Number);
      const [bh, bm] = b.scheduledTime.split(':').map(Number);
      const aMin = ah * 60 + am;
      const bMin = bh * 60 + bm;
      // Consider conflict if within 90 minutes
      if (bMin - aMin < 90) { conflictIdxs.push(i); conflictIdxs.push(i+1); }
    }
    return conflictIdxs;
  }

  function calendarShift(delta) {
    const d = _state.calendarDate;
    d.setDate(d.getDate() + delta);
    _state.calendarDate = new Date(d);
    renderCalendar();
  }

  function calendarToday() {
    _state.calendarDate = new Date();
    renderCalendar();
  }

  function _populateCalendarTechFilter() {
    const select = document.getElementById('calendar-tech-filter');
    if (!select) return;

    const settings = DB.getSettings();
    const currentValue = _state.calendarTechFilter;

    select.innerHTML = '<option value="">All Techs</option>';
    settings.technicians.forEach(tech => {
      const opt = document.createElement('option');
      opt.value = tech.id;
      opt.textContent = tech.name;
      if (tech.id === currentValue) opt.selected = true;
      select.appendChild(opt);
    });
  }

  function calendarFilterByTech(techId) {
    _state.calendarTechFilter = techId;
    renderCalendar();
  }

  function dispatchTechSchedule(techId, dateStr) {
    const settings = DB.getSettings();
    const tech = settings.technicians.find(t => t.id === techId);
    if (!tech) return;

    const jobs = DB.getJobsByDate(dateStr).filter(j => j.assignedTechId === techId);
    if (jobs.length === 0) {
      showToast('No jobs for this tech', 'info');
      return;
    }

    // Sort by time
    jobs.sort((a, b) => (a.scheduledTime || '').localeCompare(b.scheduledTime || ''));

    // Build message. _formatDispatchDate parses YYYY-MM-DD as a LOCAL date;
    // new Date(dateStr) reads it as UTC midnight and lands on the previous day.
    const dateFormatted = _formatDispatchDate(dateStr);

    let msg = `📅 *Schedule for ${tech.name}*\n`;
    msg += `${dateFormatted}\n`;
    msg += `━━━━━━━━━━━━━━━━━━━━\n\n`;

    jobs.forEach((job, i) => {
      msg += `*${i + 1}. ${job.customerName || 'Unknown'}*\n`;
      msg += `🕐 ${job.scheduledTime ? _formatTime(job.scheduledTime) : 'TBD'}\n`;
      msg += `📍 ${job.address || ''}${job.city ? ', ' + job.city : ''}${job.zip ? ' ' + job.zip : ''}\n`;
      msg += `📞 ${job.phone || 'No phone'}\n`;
      if (job.description) msg += `📝 ${job.description}\n`;
      msg += `\n`;
    });

    msg += `━━━━━━━━━━━━━━━━━━━━\n`;
    msg += `Total: ${jobs.length} job${jobs.length !== 1 ? 's' : ''}`;
    msg += `\n\nK?`;

    window.open(_waUrl(tech.phone, msg), '_blank');
    jobs.forEach(j => _stampDispatched(j.jobId));
  }

  // ══════════════════════════════════════════════════════════
  // PDF EXPORT
  // ══════════════════════════════════════════════════════════

  function toggleDetailSection(sectionId) {
    const section = document.getElementById(sectionId);
    if (section) section.classList.toggle('collapsed');
  }

  function navigateToJob(jobId) {
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }

    const parts = [job.address, job.city, job.state, job.zip].filter(Boolean);
    if (!parts.length) { showToast('No address on this job', 'warning'); return; }

    const encoded = encodeURIComponent(parts.join(', '));
    window.open('https://maps.apple.com/?daddr=' + encoded, '_blank');
  }

  function exportJobPDF(jobId) {
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }

    const settings = DB.getSettings();
    const tech = job.assignedTechId ? settings.technicians.find(t => t.id === job.assignedTechId) : null;
    const total = parseFloat(job.jobTotal) || parseFloat(job.estimatedTotal) || 0;

    const calc = PayoutEngine.calculate({
      jobTotal: total, partsCost: parseFloat(job.partsCost)||0,
      techPercent: parseFloat(job.techPercent)||0,
      contractorPct: parseFloat(job.contractorPct)||0,
      taxOption: job.taxOption || 'none',
      taxRateNY: settings.taxRateNY,
      taxRateNJ: settings.taxRateNJ,
    });

    const statusLabel = {new:'New',scheduled:'Scheduled',in_progress:'In Progress',closed:'Closed',paid:'Paid'}[job.status]||job.status;

    const printArea = document.getElementById('print-area');
    printArea.innerHTML = `
      <div class="print-header">
        <div class="print-company">On Point Home Services</div>
        <div class="print-subtitle">Garage Door &amp; Home Services</div>
        <div style="margin-top:8px"><span class="print-status-badge">${statusLabel}</span></div>
        <div class="print-job-id">Job #${job.jobId} · Created ${_formatDate(job.createdAt)}</div>
      </div>

      <div class="print-section">
        <div class="print-section-title">Customer</div>
        <div class="print-row"><span class="print-label">Name</span><span class="print-value">${_esc(job.customerName||'')}</span></div>
        <div class="print-row"><span class="print-label">Phone</span><span class="print-value">${_esc(job.phone||'')}</span></div>
        <div class="print-row"><span class="print-label">Address</span><span class="print-value">${_esc([job.address,job.city,job.state,job.zip].filter(Boolean).join(', '))}</span></div>
      </div>

      <div class="print-section">
        <div class="print-section-title">Schedule</div>
        <div class="print-row"><span class="print-label">Date</span><span class="print-value">${job.scheduledDate ? _formatDate(job.scheduledDate) : '—'}</span></div>
        <div class="print-row"><span class="print-label">Time</span><span class="print-value">${job.scheduledTime ? _formatTime(job.scheduledTime) : '—'}</span></div>
        <div class="print-row"><span class="print-label">Service</span><span class="print-value">${_esc(job.description||'—')}</span></div>
      </div>

      <div class="print-section">
        <div class="print-section-title">Assignment</div>
        <div class="print-row"><span class="print-label">Technician</span><span class="print-value">${_esc(job.assignedTechName||'—')}${job.isSelfAssigned?' (Owner)':''}</span></div>
        <div class="print-row"><span class="print-label">Company</span><span class="print-value">${job.source === 'my_lead' ? 'My Lead' : _esc(job.contractorName||job.source||'—')}</span></div>
      </div>

      <div class="print-section">
        <div class="print-section-title">Financials</div>
        <div class="print-row"><span class="print-label">Job Total</span><span class="print-value">${_fmt(calc.jobTotal)}</span></div>
        ${calc.taxAmount > 0 ? `<div class="print-row"><span class="print-label">Tax (${calc.taxRatePercent}%)</span><span class="print-value">-${_fmt(calc.taxAmount)}</span></div>` : ''}
        ${calc.partsCost > 0 ? `<div class="print-row"><span class="print-label">Parts</span><span class="print-value">-${_fmt(calc.partsCost)}</span></div>` : ''}
        ${calc.contractorFee > 0 ? `<div class="print-row"><span class="print-label">Contractor Fee (${calc.contractorPct}%)</span><span class="print-value">-${_fmt(calc.contractorFee)}</span></div>` : ''}
        <div class="print-row"><span class="print-label">${_esc(job.assignedTechName||'Tech')} Payout (${calc.techPercent}%)</span><span class="print-value">${_fmt(calc.techPayout)}</span></div>
        <div class="print-row print-total-row"><span class="print-label">Owner Payout</span><span class="print-value">${_fmt(calc.ownerPayout)}</span></div>
      </div>

      ${job.notes ? `
      <div class="print-section">
        <div class="print-section-title">Notes</div>
        <div class="print-notes">${_esc(job.notes)}</div>
      </div>` : ''}

      ${job.zelleMemo ? `
      <div class="print-section">
        <div class="print-section-title">Zelle Payment Memo</div>
        <div class="print-zelle-memo">
          <div class="print-zelle-title">&#128196; Send via Zelle to: ${_esc(tech?.zelleHandle||'')}</div>
          ${_esc(job.zelleMemo)}
        </div>
      </div>` : ''}

      <div class="print-footer">
        Printed ${new Date().toLocaleDateString()} · On Point Home Services · Internal Record
      </div>
    `;

    window.print();
    showToast('Opening print dialog...', 'info');
  }

  // ══════════════════════════════════════════════════════════
  // SETTINGS
  // ══════════════════════════════════════════════════════════

  function _loadSettingsForm() {
    console.log('[_loadSettingsForm] ╔══════════════════════════════════════════════════════════');
    console.log('[_loadSettingsForm] ║ LOADING SETTINGS FORM');
    console.log('[_loadSettingsForm] ╚══════════════════════════════════════════════════════════');

    // Reset users list loading state when entering Settings
    _usersListFetchInProgress = false;

    const s = DB.getSettings();
    console.log('[_loadSettingsForm] Settings loaded from cache:', s);
    console.log('[_loadSettingsForm] Technicians in settings:', s.technicians?.length || 0);
    console.log('[_loadSettingsForm] Technician data:', JSON.stringify(s.technicians));

    const user = Auth.getUser();
    const isAdmin = Auth.isAdmin();

    // MY INFO — non-admin sees their own profile; admin sees business settings
    let _myInfoName = '';
    if (isAdmin) {
      _setVal('s-owner-name',  s.ownerName);
      _setVal('s-owner-phone', s.ownerPhone);
      _setVal('s-owner-zelle', s.ownerZelle);
      _myInfoName = s.ownerName || '';
    } else {
      _setVal('s-owner-name',  user?.name  || '');
      _setVal('s-owner-phone', user?.phone || '');
      _myInfoName = user?.name || '';
    }
    const myInfoAvatarEl = document.getElementById('myinfo-avatar');
    if (myInfoAvatarEl) myInfoAvatarEl.textContent = (_myInfoName || '?').trim().charAt(0).toUpperCase() || '?';

    // Admin-only settings
    _setVal('s-tax-ny',          s.taxRateNY);
    _setVal('s-tax-nj',          s.taxRateNJ);
    _setVal('s-apps-script-url', s.appsScriptUrl);
    _setVal('s-default-state',   s.defaultState);
    _setVal('s-review-link',     s.reviewLink || '');
    // Funnel lists: what is in Settings, or the built-in defaults when nothing is saved yet.
    _setVal('s-job-types',    Pipeline.jobTypes(s).map(t => t.name).join('\n'));
    _setVal('s-lost-reasons', Pipeline.lostReasons(s).map(r => r.name).join('\n'));

    // Load notification preferences from user profile
    const notifPrefs = user?.notification_preferences || {};
    const notifEnabled = document.getElementById('s-notif-enabled');
    if (notifEnabled) {
      notifEnabled.checked = notifPrefs.enabled !== false;

      // Add event listener to handle permission request when toggled
      notifEnabled.onchange = async function(e) {
        const wasChecked = !this.checked; // Previous state before the change

        if (!this.checked) {
          // User is turning OFF notifications - allow it
          showToast('Notifications disabled', 'info');
          return;
        }

        // User is turning ON notifications - check permission first
        if (!('Notification' in window)) {
          showToast('Notifications not supported in this browser', 'warning');
          this.checked = false;
          return;
        }

        const currentPermission = Notification.permission;

        // Check if granted already
        if (currentPermission === 'granted') {
          this.checked = true;
          // Ensure subscription exists
          if (window.PushSubscriptionEnforcer) {
            await PushSubscriptionEnforcer.enforce();
          }
          showToast('✅ Notifications enabled!', 'success');
          return;
        }

        // Check if denied
        if (currentPermission === 'denied') {
          this.checked = false;
          showToast('❌ Notifications blocked. Go to Settings → Allow notifications for this site', 'warning', 5000);
          return;
        }

        // Permission is 'default' - need to request
        // iOS-specific handling
        const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
        const isPWA = window.navigator.standalone === true;

        if (isIOS && !isPWA) {
          // Running in Safari browser, not installed as PWA
          this.checked = false;
          showToast('📱 Add to Home Screen first: Tap Share ⬆️ → Add to Home Screen', 'warning', 8000);
          return;
        }

        // Request permission
        try {
          const permission = await Notification.requestPermission();

          if (permission === 'granted') {
            this.checked = true;
            // Register push subscription
            if (window.PushSubscriptionEnforcer) {
              await PushSubscriptionEnforcer.enforce();
            }
            showToast('✅ Notifications enabled!', 'success');
          } else {
            // User clicked "Block"
            this.checked = false;
            showToast('❌ You blocked notifications. Go to Settings to enable later', 'warning', 5000);
          }
        } catch (err) {
          console.error('[Notifications] Permission request failed:', err);
          this.checked = false;
          showToast('Failed to enable notifications: ' + (err.message || 'unknown error'), 'error');
        }
      };
    }

    // Set selected sound radio button
    const soundRadios = document.querySelectorAll('input[name="notif-sound"]');
    const selectedSound = notifPrefs.sound || 'chime';
    soundRadios.forEach(radio => {
      radio.checked = radio.value === selectedSound;
    });

    // Load notification type preferences
    const notifNewJob = document.getElementById('s-notif-new-job');
    if (notifNewJob) notifNewJob.checked = notifPrefs.newJob !== false;

    // Zelle handle visible to admin only
    const zelleGroup = document.getElementById('s-zelle-group');
    if (zelleGroup) zelleGroup.classList.toggle('hidden', !Auth.canSeeZelleMemo());

    // Hide admin-only settings sections from tech/contractor
    ['settings-myinfo-card','settings-tax-card','settings-tech-card','settings-sources-card',
     'settings-data-card','settings-defaultstate-group','settings-ai-card','s-reviewlink-group','settings-funnel-card'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('hidden', !isAdmin);
    });

    // Google Sheets sync visible to admin only
    const syncCard = document.getElementById('settings-sync-card');
    if (syncCard) syncCard.classList.toggle('hidden', !isAdmin);

    // Save button label differs by role
    const saveBtn = document.getElementById('settings-save-btn');
    if (saveBtn) saveBtn.textContent = isAdmin ? 'Save Settings' : 'Update My Profile';

    if (isAdmin) {
      _renderTechList(s.technicians);
      _renderSourceList(s.leadSources);
      _loadAiUsage();
      _renderAdminUsersSection();
    }
  }

  // Settings > Pointy Usage: what Pointy has cost (server sums the ai_usage log).
  async function _loadAiUsage() {
    const el = document.getElementById('ai-usage-body');
    if (!el) return;
    try {
      const session = await SupabaseClient.auth.getSession();
      const token = session?.data?.session?.access_token;
      const res = await fetch('/api/ai-usage', { headers: { 'Authorization': 'Bearer ' + token } });
      const u = await res.json();
      if (!res.ok) throw new Error(u.error || 'failed');
      const money = n => '$' + n.toFixed(n < 1 ? 3 : 2);
      el.innerHTML = 'Today: <b>' + money(u.today.cost) + '</b> (' + u.today.calls + (u.today.calls === 1 ? ' message' : ' messages') + ')<br>' +
        'This month: <b>' + money(u.month.cost) + '</b> (' + u.month.calls + ')<br>' +
        'All time: <b>' + money(u.all.cost) + '</b> (' + u.all.calls + ')<br>' +
        '<small>' + (u.since ? 'Counting since ' + u.since : 'Counting starts with your next Pointy message') + '</small>';
    } catch (e) {
      el.textContent = 'Could not load Pointy usage.';
    }
  }

  let _usersListFetchInProgress = false;

  async function _renderAdminUsersSection(isRetry = false) {
    const container = document.getElementById('admin-users-section');
    if (!container) return;

    // If already fetching, don't start another fetch
    if (_usersListFetchInProgress && !isRetry) {
      console.log('Users list fetch already in progress, skipping');
      return;
    }

    container.innerHTML = `<div class="settings-card">
      <div class="settings-section-title" style="display:flex;justify-content:space-between;align-items:center">
        <span>Users</span>
        <button class="btn btn-primary" style="padding:6px 14px;font-size:13px" onclick="App.showInviteModal()">+ Create Dispatcher</button>
      </div>
      <div id="admin-users-list">
        <div class="user-list-item" style="opacity:0.5;pointer-events:none">
          <div class="user-item-avatar" style="background:#E5E7EB"></div>
          <div class="user-item-info">
            <div class="user-item-name" style="background:#E5E7EB;color:transparent;border-radius:4px">Loading...</div>
            <div class="user-item-email" style="background:#E5E7EB;color:transparent;border-radius:4px;margin-top:4px;width:70%">email</div>
          </div>
        </div>
        <div class="user-list-item" style="opacity:0.4;pointer-events:none">
          <div class="user-item-avatar" style="background:#E5E7EB"></div>
          <div class="user-item-info">
            <div class="user-item-name" style="background:#E5E7EB;color:transparent;border-radius:4px">Loading...</div>
            <div class="user-item-email" style="background:#E5E7EB;color:transparent;border-radius:4px;margin-top:4px;width:60%">email</div>
          </div>
        </div>
        <div class="user-list-item" style="opacity:0.3;pointer-events:none">
          <div class="user-item-avatar" style="background:#E5E7EB"></div>
          <div class="user-item-info">
            <div class="user-item-name" style="background:#E5E7EB;color:transparent;border-radius:4px">Loading...</div>
            <div class="user-item-email" style="background:#E5E7EB;color:transparent;border-radius:4px;margin-top:4px;width:50%">email</div>
          </div>
        </div>
      </div>
    </div>`;
    container.classList.remove('hidden');

    _usersListFetchInProgress = true;

    try {
      // Ensure fresh session before fetching users
      await SupabaseClient.auth.getSession();
      const users = await Auth.getUsersForAdmin();
      const currentUserId = Auth.getUser()?.id;
      const listEl = document.getElementById('admin-users-list');
      if (!listEl) return;

      listEl.innerHTML = users.map(u => {
        const loginCode = u.magic_token || '';
        return `
        <div class="user-list-item" style="flex-direction:column;align-items:stretch;padding:12px">
          <div style="display:flex;align-items:center;gap:12px">
            <div class="user-item-avatar" style="background:${u.color||'#3B82F6'}">${_initials(u.name||u.id)}</div>
            <div class="user-item-info" style="flex:1">
              <div class="user-item-name">${_esc(u.name || 'Unknown')}</div>
              ${loginCode ? `<div style="font-size:13px;font-weight:600;font-family:monospace;color:var(--color-primary);letter-spacing:1px;margin-top:2px">CODE: ${loginCode}</div>` : ''}
            </div>
            <div class="user-item-role" style="display:flex;align-items:center;gap:6px">
              ${loginCode ? `<button class="btn-icon" onclick="navigator.clipboard.writeText('${loginCode}');App.showToast('Code copied!','success')" title="Copy login code" style="font-size:14px">📋</button>` : ''}
              <span style="font-size:12px;padding:4px 12px;background:${u.role==='admin'?'var(--color-primary)':'var(--color-surface-3)'};color:${u.role==='admin'?'#fff':'var(--color-text)'};border-radius:6px;font-weight:500;text-transform:capitalize">${u.role}</span>
              ${u.role==='dispatcher' ? `<button class="btn-icon" onclick="App.showDispatcherPermissions('${u.id}')" title="Edit permissions">&#9998;</button>` : ''}
              ${u.id !== currentUserId ? `<button class="btn-icon" style="color:var(--color-error);font-size:16px"
                onclick="App._confirmRemoveUser(this.dataset.uid,this.dataset.uname)" title="Remove user"
                data-uid="${_esc(u.id)}" data-uname="${_esc(u.name||u.email)}">&#128465;</button>` : ''}
            </div>
          </div>
        </div>
        `;
      }).join('') || '<div class="empty-state-sm">No users found</div>';
      _usersListFetchInProgress = false;
    } catch (e) {
      if (!isRetry) {
        _usersListFetchInProgress = false;
        await new Promise(resolve => setTimeout(resolve, 2000));
        return _renderAdminUsersSection(true);
      }
      const listEl = document.getElementById('admin-users-list');
      const msg = e?.message || String(e) || 'Failed to load users';
      if (listEl) listEl.innerHTML = `<div class="empty-state-sm" style="color:var(--color-error)">${_esc(msg)}<br><button class="btn-link" style="margin-top:8px" onclick="App._renderAdminUsersSection()">Retry</button></div>`;
      _usersListFetchInProgress = false;
    }
  }

  function showInviteModal() {
    if (!Auth.isAdmin()) return;
    const modal = document.getElementById('invite-modal');
    if (!modal) return;

    // Clear name field
    const nameInput = document.getElementById('invite-name');
    if (nameInput) nameInput.value = '';

    // Reset UI state
    const errEl = document.getElementById('invite-error');
    if (errEl) errEl.classList.add('hidden');

    const formBody = document.getElementById('invite-form-body');
    if (formBody) formBody.classList.remove('hidden');

    const successBody = document.getElementById('invite-success-body');
    if (successBody) successBody.classList.add('hidden');

    // Setup button with event listener
    const btn = document.getElementById('invite-submit-btn');
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Create Account';

      // Remove old listeners and add new one
      const newBtn = btn.cloneNode(true);
      btn.parentNode.replaceChild(newBtn, btn);
      newBtn.addEventListener('click', submitInvite);
      newBtn.addEventListener('touchend', submitInvite);
    }

    modal.classList.remove('hidden');
  }

  function toggleContractorFields() {
    const role = document.getElementById('invite-role')?.value;
    const isContractor = role === 'contractor';
    const isTechOrContractor = role === 'tech' || role === 'contractor';

    // Show lead source only for contractor
    document.getElementById('invite-lead-source-group')?.classList.toggle('hidden', !isContractor);

    // Show payout % for tech and contractor
    document.getElementById('invite-payout-group')?.classList.toggle('hidden', !isTechOrContractor);
  }

  function closeInviteModal() {
    document.getElementById('invite-modal')?.classList.add('hidden');
  }

  function _sendLoginCodeWA() {
    if (!_lastInvite || !_lastInvite.loginCode) {
      showToast('No login code available', 'warning');
      return;
    }
    const msg = [
      `Hi ${_lastInvite.name}! You have been added to OnPoint Pro Doors CRM.`,
      '',
      `Your login code: ${_lastInvite.loginCode}`,
      '',
      `To log in:`,
      `1. Open https://crm.onpointprodoors.com`,
      `2. Enter your login code: ${_lastInvite.loginCode}`,
      `3. You'll stay logged in automatically`,
      '',
      `Questions? Call (929) 429-2429`,
    ].join('\n');
    _openWAWithMsg('', msg);
  }

  function _openWAWithMsg(_phone, msg) {
    window.open(_waUrl('', msg), '_blank');
  }

  function _sendInviteWA() {
    const msg = _buildWAAppLinkMsg(_lastInvite.name, _lastInvite.setupLink, _lastInvite.loginEmail);
    _openWAWithMsg(_lastInvite.phone, msg);
  }

  function _sendInviteWAFromInput() {
    const phone = document.getElementById('invite-wa-phone-input')?.value?.trim() || '';
    if (!phone.replace(/\D/g, '')) { showToast('Enter a phone number', 'warning'); return; }
    const msg = _buildWAAppLinkMsg(_lastInvite.name, _lastInvite.setupLink, _lastInvite.loginEmail);
    _openWAWithMsg(phone, msg);
  }

  function _sendCredentialsWA() {
    const msg = _buildWACredentialsMsg(_lastInvite.name, _lastInvite.email, _lastInvite.password);
    _openWAWithMsg('', msg);
  }

  function _buildWACredentialsMsg(name, email, password) {
    const settings = DB.getSettings();
    const ownerPhone = settings.ownerPhone || '(929) 429-2429';
    return [
      `Hi ${name}! Welcome to On Point Pro Doors.`,
      '',
      `You've been added to the team app. Here are your login credentials:`,
      '',
      `Email: ${email}`,
      `Password: ${password}`,
      '',
      `Open the app at:`,
      `https://crm.onpointprodoors.com`,
      '',
      `If you have any issues, call us at ${ownerPhone}.`,
    ].join('\n');
  }

  function _sendUserWALink(userId) {
    const tech = (DB.getSettings().technicians || []).find(t => t.id === userId);
    if (!tech || !tech.phone) { showToast('No phone on file for this user', 'warning'); return; }
    const msg = _buildWAAppLinkMsg(tech.name || 'there', '', '');
    _openWAWithMsg(tech.phone, msg);
  }

  async function submitInvite() {
    if (!Auth.isAdmin()) {
      showToast('Not authorized', 'error');
      return;
    }

    const name  = document.getElementById('invite-name')?.value?.trim();
    const errEl = document.getElementById('invite-error');
    const btn   = document.getElementById('invite-submit-btn');

    if (!name) {
      errEl.textContent = 'Name is required.';
      errEl.classList.remove('hidden');
      return;
    }

    errEl.classList.add('hidden');
    btn.disabled    = true;
    btn.textContent = 'Creating...';

    try {
      // Auto-generate email: name.randomnumber@onpointprodoors.com
      const randomNum = Math.floor(1000 + Math.random() * 9000);
      const email = `${name.toLowerCase().replace(/\s+/g, '.')}.${randomNum}@onpointprodoors.com`;

      // Create dispatcher (generates login code)
      // Role is always 'dispatcher', no payout or lead source
      const result = await Auth.createUser(
        name,
        null,
        'dispatcher',
        null,
        null
      );

      if (!result.success || !result.loginCode) {
        throw new Error('Failed to create user or generate login code');
      }

      // Save for WhatsApp message
      _lastInvite = {
        name,
        loginCode: result.loginCode
      };

      // Refresh users list
      _renderAdminUsersSection().catch(() => {});

      // Show success screen
      document.getElementById('invite-form-body').classList.add('hidden');
      document.getElementById('invite-success-body').classList.remove('hidden');
      document.getElementById('invite-success-name').textContent = name;

      btn.disabled = false;
      btn.textContent = 'Create Account';

    } catch (e) {
      console.error('Create user error:', e);
      showToast('Error: ' + (e.message || 'Unknown error'), 'error');
      if (errEl) {
        errEl.textContent = e.message || 'Failed - please try again';
        errEl.classList.remove('hidden');
      }
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Create Account';
      }
    }
  }


  async function _confirmRemoveUser(userId, userName) {
    let jobWarning = '';
    try {
      // Check assigned jobs
      const { count: assignedCount } = await SupabaseClient
        .from('jobs')
        .select('id', { count: 'exact', head: true })
        .eq('assigned_tech_id', userId);

      // Check created jobs
      const { count: createdCount } = await SupabaseClient
        .from('jobs')
        .select('id', { count: 'exact', head: true })
        .eq('created_by', userId);

      const totalJobs = (assignedCount || 0) + (createdCount || 0);
      if (totalJobs > 0) {
        const parts = [];
        if (assignedCount > 0) parts.push(`${assignedCount} assigned`);
        if (createdCount > 0) parts.push(`${createdCount} created by them`);
        jobWarning = ` This user has ${totalJobs} job${totalJobs !== 1 ? 's' : ''} (${parts.join(', ')}). All references will be removed.`;
      }
    } catch (_e) { /* non-critical */ }

    showConfirm({
      icon:    '&#128465;',
      title:   'Remove User',
      message: `Remove ${userName} from the app?${jobWarning} This cannot be undone.`,
      okLabel: 'Remove',
      okClass: 'btn-danger',
      onOk: async () => {
        try {
          await Auth.removeUser(userId);
          showToast(`${userName} removed`, 'success');
          _renderAdminUsersSection();
        } catch (e) {
          showToast(e.message, 'error');
        }
      },
    });
  }

  async function _changeUserRole(userId, role) {
    try {
      await Auth.updateUserRole(userId, role);
      showToast(`Role updated to ${role}`, 'success');
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  function saveSettings() {
    return _withLoading('settings-save-btn', _doSaveSettings);
  }

  // "One name per line" → [{id, name}]. A name that already exists keeps its id, so
  // the jobs that reference it stay attached; a new name gets a slug id.
  function _parseNamedList(text, existing) {
    const seen = new Set();
    return String(text || '').split('\n').map(l => l.trim()).filter(Boolean).map(name => {
      const match = (existing || []).find(x => x.name.toLowerCase() === name.toLowerCase());
      let id = match ? match.id : name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'item';
      while (seen.has(id)) id += '_';
      seen.add(id);
      return { id, name };
    });
  }

  async function _doSaveSettings() {
    // Build notification preferences object
    const selectedSound = document.querySelector('input[name="notif-sound"]:checked')?.value || 'chime';
    const notifPrefs = {
      enabled: document.getElementById('s-notif-enabled')?.checked !== false,
      sound: selectedSound,
      newJob: document.getElementById('s-notif-new-job')?.checked !== false,
    };

    // Non-admin: save profile + notification preferences
    if (!Auth.isAdmin()) {
      try {
        await Auth.updateProfile({ notification_preferences: notifPrefs });
        showToast('Settings saved', 'success');
      } catch (e) {
        showToast('Failed to save settings: ' + (e.message || 'unknown error'), 'error');
      }
      return;
    }

    // Admin: also save notification preferences
    try {
      await Auth.updateProfile({ notification_preferences: notifPrefs });
    } catch (e) {
      console.error('Failed to save admin notification preferences:', e);
    }
    const settings = {
      ownerName:     document.getElementById('s-owner-name')?.value?.trim()      || '',
      ownerPhone:    document.getElementById('s-owner-phone')?.value?.trim()     || '',
      ownerZelle:    document.getElementById('s-owner-zelle')?.value?.trim()     || '',
      taxRateNY:     parseFloat(document.getElementById('s-tax-ny')?.value)       || 8.875,
      taxRateNJ:     parseFloat(document.getElementById('s-tax-nj')?.value)       || 6.625,
      appsScriptUrl: document.getElementById('s-apps-script-url')?.value?.trim() || '',
      defaultState:  document.getElementById('s-default-state')?.value           || 'NY',
      reviewLink:    document.getElementById('s-review-link')?.value?.trim()     || '',
      jobTypes:      _parseNamedList(document.getElementById('s-job-types')?.value, Pipeline.jobTypes(DB.getSettings())),
      lostReasons:   _parseNamedList(document.getElementById('s-lost-reasons')?.value, Pipeline.lostReasons(DB.getSettings())),
    };
    if (settings.reviewLink && !/^https?:\/\//i.test(settings.reviewLink)) {
      showToast('The review link must start with https://', 'warning'); return;
    }
    if (!settings.jobTypes.length || !settings.lostReasons.length) {
      showToast('Job types and lost reasons cannot be empty', 'warning'); return;
    }

    if (settings.taxRateNY < 0 || settings.taxRateNY > 20) {
      showToast('NY tax rate must be between 0-20%', 'warning'); return;
    }
    if (settings.taxRateNJ < 0 || settings.taxRateNJ > 20) {
      showToast('NJ tax rate must be between 0-20%', 'warning'); return;
    }

    try {
      await DB.saveSettings(settings);
      showToast('Settings saved', 'success');
    } catch (e) {
      showToast('Failed to save settings: ' + (e.message || 'unknown error'), 'error');
    }
  }

  // ── NOTIFICATIONS ──────────────────────────────────────

  function testNotificationSound() {
    const sound = document.getElementById('s-notif-sound')?.value || 'chime';
    if (sound === 'none') {
      showToast('Sound is set to Silent', 'info');
      return;
    }

    // Play the selected sound
    if (window.NotificationSounds) {
      window.NotificationSounds.play(sound);
    } else {
      showToast('Sound system not loaded yet', 'warning');
    }
  }

  async function testNotification() {
    const btn = document.getElementById('btn-test-notification');
    if (!btn) return;

    btn.disabled = true;
    btn.textContent = 'Sending...';

    try {
      // Check if notifications are supported
      if (!('Notification' in window)) {
        showToast('Notifications not supported in this browser', 'warning');
        return;
      }

      // Check permission
      let permission = Notification.permission;
      if (permission === 'default') {
        permission = await Notification.requestPermission();
      }

      if (permission !== 'granted') {
        showToast('Notification permission denied', 'warning');
        return;
      }

      // Show test notification
      const notification = new Notification('ON POINT CRM', {
        body: 'This is a test notification. If you can see this, notifications are working!',
        icon: '/favicon.ico',
        badge: '/favicon.ico',
        tag: 'test-notification',
        requireInteraction: false,
      });

      // Play sound
      const sound = document.getElementById('s-notif-sound')?.value || 'chime';
      if (sound !== 'none' && window.NotificationSounds) {
        window.NotificationSounds.play(sound);
      }

      notification.onclick = () => {
        window.focus();
        notification.close();
      };

      showToast('Test notification sent!', 'success');

    } catch (e) {
      showToast('Failed to send notification: ' + (e.message || 'unknown error'), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send Test Notification';
    }
  }

  async function requestPushPermission() {
    try {
      if (!('Notification' in window)) {
        showToast('Notifications not supported in this browser', 'warning');
        return;
      }

      const permission = await Notification.requestPermission();

      if (permission === 'granted') {
        // Subscribe to push notifications
        await Auth.subscribeToPush();
        showToast('Notifications enabled! You\'ll be notified when jobs are assigned', 'success');
        _updatePushBanner(); // Hide banner
      } else {
        showToast('Notification permission denied', 'warning');
      }
    } catch (e) {
      showToast('Failed to enable notifications: ' + (e.message || 'unknown error'), 'error');
    }
  }

  function _updatePushBanner() {
    const pushBanner = document.getElementById('push-permission-banner');
    const iphoneBanner = document.getElementById('iphone-pwa-banner');

    const hasPermission = 'Notification' in window && Notification.permission === 'granted';

    // Show push permission banner for ALL users who haven't granted permission
    if (pushBanner) {
      pushBanner.classList.toggle('hidden', hasPermission);
    }

    // Show iPhone PWA banner only on iOS devices that haven't installed as PWA
    if (iphoneBanner) {
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
      const isStandalone = window.matchMedia('(display-mode: standalone)').matches ||
                           window.navigator.standalone === true;
      const shouldShowIOSBanner = isIOS && !isStandalone && !hasPermission;
      iphoneBanner.classList.toggle('hidden', !shouldShowIOSBanner);
    }
  }

  // ── TECHNICIANS ────────────────────────────────────────

  function _renderTechList(techs = []) {
    const list = document.getElementById('tech-list');
    if (!list) return;

    const techCountEl = document.getElementById('tech-count');
    if (techCountEl) techCountEl.textContent = (techs || []).length;

    if (!techs || techs.length === 0) {
      list.innerHTML = '<div class="empty-state-sm">No technicians yet. Add your first one above.</div>';
      return;
    }

    list.innerHTML = techs.map(t => `
      <div class="settings-list-item">
        <span class="settings-item-dot" style="background:${t.color||'#3B82F6'}"></span>
        <div class="settings-item-info">
          <div class="settings-item-name">${_esc(t.name)} ${t.isOwner ? '★ Owner' : ''}</div>
          <div class="settings-item-sub">${t.percent||0}% · ${t.zipCodes?.join(', ')||'No ZIPs'}</div>
        </div>
        <div class="settings-item-actions">
          <button class="btn-icon" onclick="App.showTechModal('${t.id}')" title="Edit">&#9998;</button>
          <button class="btn-icon" onclick="App.deleteTech('${t.id}')" title="Delete" style="color:var(--color-error)">&#128465;</button>
        </div>
      </div>
    `).join('');
  }

  function showTechModal(techId) {
    // Tech profiles are for job assignment only (not user accounts)
    const settings = DB.getSettings();
    const tech = techId ? settings.technicians.find(t => t.id === techId) : null;
    const title = document.getElementById('tech-modal-title');
    if (title) title.textContent = tech ? 'Edit Technician' : 'Add Technician';

    document.getElementById('m-tech-id').value         = tech?.id        || '';
    document.getElementById('m-tech-name').value       = tech?.name      || '';
    document.getElementById('m-tech-phone').value      = tech?.phone     || '';
    document.getElementById('m-tech-pct').value        = tech?.percent   || '';
    document.getElementById('m-tech-zelle').value      = tech?.zelle || '';
    document.getElementById('m-tech-zips').value       = tech?.zipCodes?.join(', ') || '';
    document.getElementById('m-tech-color').value      = tech?.color     || '#3B82F6';
    document.getElementById('m-tech-is-owner').checked = tech?.isOwner   || false;

    showModal('modal-tech');
  }

  function saveTech() {
    return _withLoading('btn-save-tech', _doSaveTech);
  }

  async function _doSaveTech() {
    if (!Auth.isAdmin()) {
      showToast('Only admins can manage technicians', 'error');
      return;
    }
    const name = document.getElementById('m-tech-name')?.value?.trim();
    if (!name) { showToast('Enter technician name', 'warning'); return; }

    const pct = parseFloat(document.getElementById('m-tech-pct')?.value) || 0;
    if (pct < 0 || pct > 100) { showToast('Payout % must be 0-100', 'warning'); return; }

    let techId = document.getElementById('m-tech-id')?.value;
    if (!techId) {
      techId = DB.generateId();
    }

    const zipsRaw  = document.getElementById('m-tech-zips')?.value || '';
    const zipCodes = zipsRaw.split(',').map(z => z.trim()).filter(z => /^\d{5}$/.test(z));
    const isOwner  = document.getElementById('m-tech-is-owner')?.checked || false;
    const zelle    = document.getElementById('m-tech-zelle')?.value?.trim()  || '';
    const phone    = document.getElementById('m-tech-phone')?.value?.trim()  || '';
    const color    = document.getElementById('m-tech-color')?.value          || '#3B82F6';

    try {
      const settings = DB.getSettings();
      const techs = [...(settings.technicians || [])];
      if (isOwner) techs.forEach(t => { if (t.id !== techId) t.isOwner = false; });
      const idx = techs.findIndex(t => t.id === techId);
      const updated = { id: techId, name, phone, color, percent: pct, zelle, zipCodes, isOwner, isUserAccount: false };
      if (idx >= 0) techs[idx] = updated; else techs.push(updated);

      console.log('[saveTech] 🔍 Technician data:', JSON.stringify(updated));
      console.log('[saveTech] 🔍 Total technicians:', techs.length);

      // Save via server endpoint (bypasses PostgREST schema cache via RPC)
      console.log('[saveTech] 💾 Saving to database...');
      const standaloneTechs = techs.filter(t => !t.isUserAccount);

      const session = await SupabaseClient.auth.getSession();
      if (!session?.data?.session?.access_token) {
        throw new Error('No active session');
      }

      const response = await fetch('/api/save-technicians', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.data.session.access_token}`
        },
        body: JSON.stringify({ technicians: standaloneTechs })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        console.error('[saveTech] Server error:', errorData);
        throw new Error(errorData.error || `Save failed: ${response.status}`);
      }

      // Update localStorage cache
      DB.updateSettingsCache({ ...DB.getSettings(), technicians: techs });
      console.log('[saveTech] ✅ Database save successful');

      // Re-render UI
      _renderTechList(techs);
      _renderTechSelector();
      closeModal();
      showToast(`${name} saved`, 'success');
      console.log('[saveTech] ✅ Complete - technician will persist after refresh');
    } catch (e) {
      console.error('[saveTech] ❌ PRODUCTION ERROR:', e);
      showToast('Failed to save: ' + (e.message || 'unknown error'), 'error');
    }
  }

  function deleteTech(techId) {
    if (!Auth.isAdmin()) {
      showToast('Only admins can manage technicians', 'error');
      return;
    }
    const settings = DB.getSettings();
    const tech = (settings.technicians || []).find(t => t.id === techId);
    showConfirm({
      icon: '&#128465;',
      title: 'Remove Technician?',
      message: `Remove ${tech ? tech.name : 'this person'} from the technician list? This also removes their profile from the system.`,
      okLabel: 'Remove',
      onOk: async () => {
        try {
          // Only delete from profiles if this is a user account
          if (tech?.isUserAccount) {
            console.log('[deleteTech] Deleting user profile:', techId);
            await DB.deleteProfile(techId);
          } else {
            console.log('[deleteTech] Standalone tech, not deleting from profiles');
          }

          // Remove from technicians list
          const updated = (settings.technicians || []).filter(t => t.id !== techId);

          // Save via server endpoint (bypasses PostgREST schema cache via RPC)
          const standaloneTechs = updated.filter(t => !t.isUserAccount);

          const session = await SupabaseClient.auth.getSession();
          if (!session?.data?.session?.access_token) {
            throw new Error('No active session');
          }

          const response = await fetch('/api/save-technicians', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${session.data.session.access_token}`
            },
            body: JSON.stringify({ technicians: standaloneTechs })
          });

          if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.error || `Delete save failed: ${response.status}`);
          }

          // Update localStorage cache
          DB.updateSettingsCache({ ...DB.getSettings(), technicians: updated });

          _renderTechList(DB.getSettings().technicians);
          _renderTechSelector();
          showToast('Technician removed', 'success');
        } catch (e) {
          console.error('[deleteTech] Error:', e);
          showToast('Failed to remove: ' + (e.message || 'unknown error'), 'error');
        }
      }
    });
  }

  // ── SETTINGS ACCORDION — Technicians / Companies collapse by default ──
  function toggleSettingsList(key) {
    const wrap    = document.getElementById(`${key}-list-wrap`);
    const chevron = document.getElementById(`${key}-list-chevron`);
    if (!wrap) return;
    const isOpen = wrap.classList.toggle('open');
    if (chevron) chevron.classList.toggle('open', isOpen);
  }

  // ── LEAD SOURCES ─────────────────────────────────────

  async function _renderSourceList(sources = []) {
    const list = document.getElementById('source-list');
    if (!list) return;

    const sourceCountEl = document.getElementById('source-count');
    if (sourceCountEl) sourceCountEl.textContent = (sources || []).length;

    if (!sources || sources.length === 0) {
      list.innerHTML = '<div class="empty-state-sm">No custom sources. "My Lead" is always available.</div>';
      return;
    }

    list.innerHTML = sources.map(s => `
      <div class="settings-list-item">
        <div class="settings-item-info">
          <div class="settings-item-name">${_esc(s.name)}</div>
        </div>
        <div class="settings-item-actions">
          <button class="btn-icon" onclick="App.showSourceModal('${s.id}')" title="Edit">&#9998;</button>
          <button class="btn-icon" onclick="App.deleteSource('${s.id}')" title="Delete" style="color:var(--color-error)">&#128465;</button>
        </div>
      </div>
    `).join('');
  }

  async function showSourceModal(sourceId) {
    const settings = DB.getSettings();
    const source = sourceId ? settings.leadSources.find(s => s.id === sourceId) : null;
    const title = document.getElementById('source-modal-title');
    if (title) title.textContent = source ? 'Edit Company' : 'Add Company';

    document.getElementById('m-source-id').value   = source?.id   || '';
    document.getElementById('m-source-name').value = source?.name || '';

    showModal('modal-source');
  }

  function saveSource() {
    return _withLoading('btn-save-source', _doSaveSource);
  }

  async function _doSaveSource() {
    if (!Auth.isAdmin()) {
      showToast('Only admins can manage lead sources', 'error');
      return;
    }
    const name = document.getElementById('m-source-name')?.value?.trim();
    if (!name) { showToast('Enter source name', 'warning'); return; }

    const pct = parseFloat(document.getElementById('m-source-pct')?.value) || 0;
    const settings = DB.getSettings();
    const sources = [...(settings.leadSources || [])];
    const existingId = document.getElementById('m-source-id')?.value;

    // Block duplicate names (case-insensitive), ignoring the record being edited
    const nameLC = name.toLowerCase();
    const duplicate = sources.find(s => s.name.toLowerCase() === nameLC && s.id !== existingId);
    if (duplicate) { showToast(`"${name}" already exists`, 'warning'); return; }

    const data = {
      id: existingId || DB.generateId(),
      name,
      contractorPercent: pct,
    };

    if (existingId) {
      const idx = sources.findIndex(s => s.id === existingId);
      if (idx >= 0) sources[idx] = data; else sources.push(data);
    } else {
      sources.push(data);
    }

    try {
      await DB.saveSettings({ leadSources: sources });
      _renderSourceList(sources);
      _populateSourceDropdown();
      closeModal();
      showToast(`${name} saved`, 'success');
    } catch (e) {
      showToast('Failed to save: ' + (e.message || 'unknown error'), 'error');
    }
  }

  function deleteSource(sourceId) {
    if (!Auth.isAdmin()) {
      showToast('Only admins can manage lead sources', 'error');
      return;
    }
    showConfirm({
      icon: '&#128465;',
      title: 'Delete Source?',
      message: 'Remove this lead source?',
      okLabel: 'Delete',
      onOk: async () => {
        try {
          const settings = DB.getSettings();
          const sources = (settings.leadSources || []).filter(s => s.id !== sourceId);
          await DB.saveSettings({ leadSources: sources });
          _renderSourceList(sources);
          _populateSourceDropdown();
          showToast('Source deleted', 'success');
        } catch (e) {
          showToast('Failed to delete: ' + (e.message || 'unknown error'), 'error');
        }
      }
    });
  }

  // ══════════════════════════════════════════════════════════
  // KANBAN PIPELINE VIEW
  // ══════════════════════════════════════════════════════════

  function toggleJobsView() {
    _jobsViewMode = _jobsViewMode === 'list' ? 'kanban' : 'list';
    localStorage.setItem('op_jobs_view', _jobsViewMode);
    const listEl   = document.getElementById('jobs-list-container');
    const boardEl  = document.getElementById('jobs-kanban-board');
    const toggleEl = document.getElementById('btn-toggle-view');
    if (_jobsViewMode === 'kanban') {
      if (listEl)   listEl.classList.add('hidden');
      if (boardEl)  boardEl.classList.remove('hidden');
      if (toggleEl) toggleEl.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="1" width="5" height="14" rx="1"/><rect x="10" y="1" width="5" height="14" rx="1"/></svg>';
      renderKanban();
    } else {
      if (listEl)   listEl.classList.remove('hidden');
      if (boardEl)  boardEl.classList.add('hidden');
      if (toggleEl) toggleEl.innerHTML = '&#9776;';
      renderJobList();
    }
  }

  function renderKanban() {
    const board = document.getElementById('jobs-kanban-board');
    if (!board) return;

    let jobs = DB.searchJobs(_state.jobSearch);
    if (_state.jobFilterTech)   jobs = jobs.filter(j => j.assignedTechId === _state.jobFilterTech);
    if (_state.jobFilterSource) jobs = jobs.filter(j => j.source === _state.jobFilterSource);

    // The board IS the funnel: one column per stage (see js/pipeline.js). Done and
    // Lost show the last 30 days only, so the board stays light.
    const monthAgo = Pipeline.addDays(_todayStr(), -30);
    const cols = [
      { id: 'lead',       label: 'Leads',       cls: 'kc-new' },
      { id: 'booked',     label: 'Booked',      cls: 'kc-scheduled' },
      { id: 'dispatched', label: 'Dispatched',  cls: 'kc-inprogress' },
      { id: 'estimate',   label: 'Estimates',   cls: 'kc-followup' },
      { id: 'done',       label: 'Done · 30d',  cls: 'kc-paid' },
      { id: 'lost',       label: 'Lost · 30d',  cls: 'kc-lost' },
    ];
    const byStage = {};
    cols.forEach(c => { byStage[c.id] = []; });
    jobs.forEach(j => {
      const s = Pipeline.stageOf(j);
      if (s === 'done' && (j.paidAt || j.scheduledDate || '').slice(0, 10) < monthAgo) return;
      if (s === 'lost' && (j.lostAt || j.updatedAt || '').slice(0, 10) < monthAgo) return;
      byStage[s].push(j);
    });

    const strip = document.getElementById('board-funnel');
    if (strip) { strip.innerHTML = _funnelSummaryHTML(jobs); strip.classList.remove('hidden'); }

    board.innerHTML = cols.map(c => _kanbanColumn(c.id, c.label, c.cls, byStage[c.id])).join('');

    // Wire drag-and-drop
    board.querySelectorAll('.kanban-card').forEach(card => {
      card.addEventListener('dragstart', e => {
        e.dataTransfer.setData('text/plain', card.dataset.jobId);
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
    });

    board.querySelectorAll('.kanban-column').forEach(col => {
      col.addEventListener('dragover', e => {
        e.preventDefault();
        col.classList.add('drag-over');
      });
      col.addEventListener('dragleave', e => {
        if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over');
      });
      col.addEventListener('drop', e => {
        e.preventDefault();
        col.classList.remove('drag-over');
        const jobId = e.dataTransfer.getData('text/plain');
        const to = col.dataset.status; // a stage id
        if (!jobId || !to) return;
        _moveToStage(jobId, to);
      });

      // Touch drag support (simplified: tap to open, long-press not needed for touch)
      col.addEventListener('touchend', () => col.classList.remove('drag-over'));
    });
  }

  // Board drag = the same moves the buttons make. Money, quotes and reasons still go
  // through their own sheets, so nothing is decided by accident.
  function _moveToStage(jobId, to) {
    const job = DB.getJobById(jobId);
    if (!job) return;
    if (Pipeline.stageOf(job) === to) return;
    if (!Auth.canEditAllJobs()) { showToast('Not authorized', 'error'); return; }
    if (job.status === 'paid') { showToast('A paid job stays put — reopen it from the job screen', 'warning'); return; }
    if (to === 'done')     { showCloseJobModal(jobId); return; }
    if (to === 'lost')     { openLostSheet(jobId); return; }
    if (to === 'estimate') { showEstimateModal(jobId); return; }
    const today = _todayStr();
    if (to === 'lead')       DB.saveJob({ ...job, status: 'new', scheduledDate: '', scheduledTime: '', dispatchedAt: null, dispatchedTo: '', followUpAt: null });
    if (to === 'booked')     DB.saveJob({ ...job, status: 'scheduled', scheduledDate: job.scheduledDate || today, dispatchedAt: null, dispatchedTo: '', followUpAt: null });
    if (to === 'dispatched') DB.saveJob({ ...job, status: 'scheduled', scheduledDate: job.scheduledDate || today, followUpAt: null, dispatchedAt: new Date().toISOString(), dispatchedTo: job.assignedTechName || '' });
    SyncManager.queueJob(jobId);
    showToast(`${job.customerName || 'Job'} → ${Pipeline.stageLabel(to)}`, 'success');
    renderKanban();
  }

  // Counts per stage + close rate, shown above the board.
  function _funnelSummaryHTML(jobs) {
    const c = { lead: 0, booked: 0, dispatched: 0, done: 0, estimate: 0, lost: 0 };
    jobs.forEach(j => { c[Pipeline.stageOf(j)]++; });
    const decided = c.done + c.lost;
    const closeRate = decided ? Math.round(c.done / decided * 100) : 0;
    return `<div class="bf-main">${['lead', 'booked', 'dispatched', 'done'].map(id =>
        `<div class="bf-cell"><b>${c[id]}</b><span>${Pipeline.stageLabel(id)}</span></div>`).join('<div class="bf-arrow">&rsaquo;</div>')}</div>
      <div class="bf-side"><span>Estimates <b>${c.estimate}</b></span><span>Lost <b>${c.lost}</b></span><span>Close rate <b>${closeRate}%</b></span></div>`;
  }

  function _kanbanColumn(status, label, cls, jobs) {
    const cards = jobs.map(j => _kanbanCard(j)).join('');
    return `<div class="kanban-column ${cls}" data-status="${status}">
      <div class="kanban-col-header">
        <span class="kanban-col-title">${label}</span>
        <span class="kanban-col-count">${jobs.length}</span>
      </div>
      <div class="kanban-col-body">
        ${jobs.length === 0 ? '<div class="kanban-empty">Empty</div>' : cards}
      </div>
    </div>`;
  }

  function _kanbanCard(job) {
    const settings = DB.getSettings();
    const tech = job.assignedTechId ? settings.technicians.find(t => t.id === job.assignedTechId) : null;
    const total = parseFloat(job.jobTotal) || parseFloat(job.estimatedTotal) || 0;
    const totalStr = Auth.canSeeFinancials() && total > 0 ? _fmt(total) : '';
    const timeStr = job.scheduledTime ? _formatTime(job.scheduledTime) : '';
    const dateStr = job.scheduledDate ? _formatDate(job.scheduledDate) : '';
    const isFollowUp = job.status === 'follow_up' || Pipeline.isOverdue(job, _todayStr());
    return `<div class="kanban-card${isFollowUp ? ' kanban-card-urgent' : ''}" draggable="true" data-job-id="${job.jobId}"
         onclick="App.openJobDetail('${job.jobId}')">
      <div class="kanban-card-name">${_esc(job.customerName || 'Unknown')}</div>
      ${job.jobType ? `<div class="kanban-card-addr" style="font-weight:700">${_esc(Pipeline.typeName(job.jobType, settings))}</div>` : ''}
      ${job.address ? `<div class="kanban-card-addr">${_esc(job.address)}${job.city ? ', ' + _esc(job.city) : ''}</div>` : ''}
      ${dateStr ? `<div class="kanban-card-date">${dateStr}${timeStr ? ' · ' + timeStr : ''}</div>` : ''}
      <div class="kanban-card-footer">
        ${tech ? `<span class="kanban-card-tech" style="color:${tech.color || '#64748B'}">● ${_esc(tech.name)}</span>` : '<span></span>'}
        ${totalStr ? `<span class="kanban-card-total">${totalStr}</span>` : ''}
      </div>
    </div>`;
  }

  // ══════════════════════════════════════════════════════════
  // THEME — light/dark with localStorage persistence (default light)
  // ══════════════════════════════════════════════════════════

  // Keep the iOS/Android status-bar tint matching the app's OWN theme, not the
  // phone's system scheme. Light top (#F2F2F7) was showing navy when the phone
  // was in system dark mode.
  function _applyThemeColor(theme) {
    const color = theme === 'dark' ? '#0F172A' : '#F2F2F7';
    let m = document.querySelector('meta[name="theme-color"]');
    if (!m) { m = document.createElement('meta'); m.name = 'theme-color'; document.head.appendChild(m); }
    m.setAttribute('content', color);
  }

  function _initDarkMode() {
    const saved = localStorage.getItem('op_theme') || 'light';
    document.documentElement.setAttribute('data-theme', saved);
    _applyThemeColor(saved);
    _syncThemeToggleUI(saved);
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    const next = current === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('op_theme', next);
    _applyThemeColor(next);
    _syncThemeToggleUI(next);
  }

  function _syncThemeToggleUI(theme) {
    const pill = document.getElementById('theme-toggle-pill');
    if (!pill) return;
    pill.querySelectorAll('.theme-toggle-opt').forEach(b => {
      b.classList.toggle('active', b.dataset.theme === theme);
    });
  }

  // ══════════════════════════════════════════════════════════
  // PULL TO REFRESH
  // ══════════════════════════════════════════════════════════

  function _initPullToRefresh() {
    const mainContent = document.getElementById('main-content');
    const indicator   = document.getElementById('ptr-indicator');
    if (!mainContent || !indicator) return;

    const THRESHOLD = 70;

    mainContent.addEventListener('touchstart', e => {
      const active = document.querySelector('.view.active');
      if (active && active.scrollTop === 0) {
        _ptr.startY  = e.touches[0].clientY;
        _ptr.pulling = true;
        indicator.classList.remove('ptr-loading', 'ptr-ready');
      }
    }, { passive: true });

    mainContent.addEventListener('touchmove', e => {
      if (!_ptr.pulling) return;
      const delta = e.touches[0].clientY - _ptr.startY;
      if (delta > THRESHOLD) {
        indicator.classList.add('ptr-ready');
      } else {
        indicator.classList.remove('ptr-ready');
      }
    }, { passive: true });

    mainContent.addEventListener('touchend', async () => {
      if (!_ptr.pulling) return;
      _ptr.pulling = false;
      if (!indicator.classList.contains('ptr-ready')) return;
      indicator.classList.remove('ptr-ready');
      indicator.classList.add('ptr-loading');
      const safetyTimeout = setTimeout(() => indicator.classList.remove('ptr-loading'), 5000);
      try {
        await DB._syncJobsDown();
        renderDashboard();
        renderJobList();
        if (_jobsViewMode === 'kanban') renderKanban();
        showToast('Refreshed', 'success', 1500);
      } catch (e) {
        console.error('Pull to refresh failed:', e);
      } finally {
        clearTimeout(safetyTimeout);
        setTimeout(() => indicator.classList.remove('ptr-loading'), 600);
      }
    }, { passive: true });
  }

  // ══════════════════════════════════════════════════════════
  // FOLLOW-UP REMIND (estimates: email only) + CUSTOMER TEXTS
  // ══════════════════════════════════════════════════════════

  function sendFollowUpWhatsApp(jobId) {
    const job = DB.getJobById(jobId);
    if (!job) return;
    openMessageSheet(jobId, job.status === 'follow_up' ? 'estimate' : 'checkin');
  }

  // ── CUSTOMER MESSAGES — WhatsApp, or copy to paste into iMessage/SMS. Nothing is
  // sent automatically: he reads and sends every one. Templates follow the funnel.
  const BRAND = 'On Point Pro Doors';
  function _firstName(job) { return (job.customerName || 'there').trim().split(/\s+/)[0]; }
  function _whenText(job) {
    if (!job.scheduledDate) return '';
    const today = _todayStr();
    const day = job.scheduledDate === today ? 'today'
              : job.scheduledDate === Pipeline.addDays(today, 1) ? 'tomorrow'
              : 'on ' + _formatDate(job.scheduledDate);
    return day + (job.scheduledTime ? ' between ' + _formatTime(job.scheduledTime) : '');
  }
  // The review funnel page: 4-5 stars go to Google, 1-3 come to him privately.
  function _reviewUrl(settings) {
    const g = (settings.reviewLink || '').trim();
    if (!g) return '';
    const p = String(settings.ownerPhone || '').replace(/\D/g, '');
    return location.origin + '/review.html?g=' + encodeURIComponent(g) + (p ? '&p=' + p : '') + '&n=' + encodeURIComponent(BRAND);
  }
  function _msgTemplates(job) {
    const s = DB.getSettings();
    const first = _firstName(job);
    const when = _whenText(job);
    const tech = job.assignedTechName ? job.assignedTechName.trim().split(/\s+/)[0] : 'our technician';
    const review = Pipeline.reviewLink(job) || _reviewUrl(s);
    const list = [];
    if (Pipeline.isOpen(job) && job.scheduledDate) {
      list.push({ id: 'confirm', title: 'Confirm the appointment', text: `Hi ${first}, it's ${BRAND}. Confirming your garage door appointment ${when}. Reply here if anything changes. Thank you!` });
      list.push({ id: 'onway', title: 'On the way', text: `Hi ${first}, ${tech} from ${BRAND} is on the way to you now. See you soon!` });
    }
    if (job.status === 'paid' || job.status === 'closed') {
      list.push({ id: 'review', title: job.reviewRequestedAt ? 'Ask for a review (again)' : 'Ask for a review', text: `Hi ${first}, this is ${BRAND}. Thank you for having us out. If you have a minute, a Google review would help us a lot${review ? ': ' + review : '.'}` });
      list.push({ id: 'checkin', title: 'Check in after the job', text: `Hi ${first}, ${BRAND} checking in — is the garage door working the way it should? If anything is off, reply here and we will take care of it.` });
    }
    if (!list.length) list.push({ id: 'checkin', title: 'Check in', text: `Hi ${first}, ${BRAND} here — how can we help with your garage door? Reply here or call us at ${s.ownerPhone || '(929) 429-2429'}.` });
    return list;
  }
  // Remind on an estimate = ONE follow-up email from service@, sent by the server (owner 11-21: "only email").
  // The server keeps the rules: two follow-ups per estimate, none after the customer answered, one a day.
  let _reminding = false;
  async function remindEmail(jobId) {
    if (!Auth.isAdminOrDisp() || _reminding) return;
    _reminding = true;
    showToast('Sending the follow-up email...', 'info', 4000);
    try {
      const session = await SupabaseClient.auth.getSession();
      const token = session?.data?.session?.access_token;
      const res = await fetch('/api/remind-email', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token }, body: JSON.stringify({ jobId }) });
      const r = await res.json();
      showToast(r.msg || r.error || 'Email could not be sent', r.ok ? 'success' : 'warning', 7000);
    } catch (e) {
      showToast('Email could not be sent - check the connection', 'error', 6000);
    } finally { _reminding = false; }
  }
  function openMessageSheet(jobId, kind) {
    if (!Auth.isAdminOrDisp()) return;
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }
    if (job.status === 'follow_up') { remindEmail(jobId); return; }   // estimate reminders are email only (owner 11-21)
    const phone = _cleanPhoneForWA(job.phone);
    if (!phone) { showToast('No valid phone on this job', 'warning'); return; }
    if (kind === 'review' && !(DB.getSettings().reviewLink || '').trim()) showToast('Tip: add your Google review link in Settings so the message includes it', 'warning', 5000);
    const templates = _msgTemplates(job);
    const ex = document.getElementById('dispatch-choice-overlay');
    if (ex) ex.remove();
    const ov = document.createElement('div');
    ov.id = 'dispatch-choice-overlay';
    ov.className = 'dispatch-choice-overlay';
    ov.addEventListener('click', (e) => { if (e.target === ov) ov.remove(); });
    const sheet = document.createElement('div');
    sheet.className = 'dispatch-choice-sheet msg-sheet';
    sheet.innerHTML =
      '<div class="dispatch-choice-handle"></div>' +
      '<div class="dispatch-choice-title">Text ' + _esc(_firstName(job)) + '</div>' +
      '<div class="dispatch-choice-sub">' + _esc(job.phone) + ' · "Send text" goes out from 929-429-2429</div>' +
      templates.map((t, i) =>
        '<div class="msg-card' + (kind && t.id === kind ? ' msg-card-hot' : '') + '">' +
          '<div class="msg-title">' + _esc(t.title) + '</div>' +
          '<div class="msg-text">' + _esc(t.text) + '</div>' +
          '<div class="msg-actions"><button type="button" class="btn btn-primary btn-sm" data-i="' + i + '" data-act="quo">Send text</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-i="' + i + '" data-act="wa">WhatsApp</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-i="' + i + '" data-act="copy">Copy</button></div>' +
        '</div>').join('') +
      '<button type="button" class="dispatch-choice-cancel">Cancel</button>';
    ov.appendChild(sheet);
    document.body.appendChild(ov);
    sheet.querySelector('.dispatch-choice-cancel').addEventListener('click', () => ov.remove());
    sheet.querySelectorAll('.msg-actions button').forEach(b => b.addEventListener('click', () => {
      const t = templates[parseInt(b.dataset.i, 10)];
      if (!t) return;
      ov.remove();
      if (b.dataset.act === 'quo') { quoText(jobId, t); return; }
      if (b.dataset.act === 'wa') {
        window.open(_waUrl(phone, t.text), '_blank', 'noopener');
        _afterMessage(jobId, t.id);
      } else if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t.text)
          .then(() => { showToast('Copied — paste it into your text app', 'success'); _afterMessage(jobId, t.id); })
          .catch(() => showToast('Copy failed', 'error'));
      } else showToast('Clipboard not available', 'error');
    }));
  }
  // "Send text": the server texts the job's phone from the Quo line. One press = one text.
  let _texting = false;
  async function quoText(jobId, t) {
    if (!Auth.isAdminOrDisp() || _texting) return;
    _texting = true;
    showToast('Sending the text...', 'info', 4000);
    try {
      const session = await SupabaseClient.auth.getSession();
      const token = session?.data?.session?.access_token;
      const res = await fetch('/api/quo-text', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token }, body: JSON.stringify({ jobId, text: t.text }) });
      const r = await res.json().catch(() => ({}));
      if (res.ok && r.ok) { showToast('Text sent from 929-429-2429', 'success', 5000); _afterMessage(jobId, t.id); }
      else showToast(r.error || 'The text was not sent', 'warning', 8000);
    } catch (e) {
      showToast('The text was not sent - check the connection', 'error', 6000);
    } finally { _texting = false; }
  }
  // What the message meant for the funnel.
  function _afterMessage(jobId, kind) {
    const job = DB.getJobById(jobId);
    if (!job) return;
    if (kind === 'review') {
      DB.saveJob({ ...job, reviewRequestedAt: new Date().toISOString() });
      SyncManager.queueJob(jobId);
    }
    _refreshAfterJobChange(jobId);
  }
  function skipReview(jobId) {
    const job = DB.getJobById(jobId);
    if (!job) return;
    DB.saveJob({ ...job, reviewRequestedAt: new Date().toISOString() });
    _refreshAfterJobChange(jobId);
  }
  // The customer said yes to an estimate: back into the funnel as a booked job.
  function winEstimate(jobId) {
    if (!Auth.canEditAllJobs()) { showToast('Not authorized', 'error'); return; }
    const job = DB.getJobById(jobId);
    if (!job) return;
    DB.saveJob({ ...job, status: 'scheduled', scheduledDate: job.scheduledDate || _todayStr(), followUpAt: null, dispatchedAt: null, dispatchedTo: '' });
    SyncManager.queueJob(jobId);
    showToast('Won! Now set the date and time', 'success');
    _refreshAfterJobChange(jobId);
    showEditJobModal(jobId);
  }
  // Estimate panel on the job screen: amount, cadence progress, next reminder, Won.
  function _estimatePanelHTML(job) {
    if (job.status !== 'follow_up') return '';
    const n = job.followUpCount || 0, max = Pipeline.FOLLOW_UP_DAYS.length;
    const due = _followUpDay(job);
    const amt = parseFloat(job.estimatedTotal) || 0;
    return `<div class="est-panel">
      <div class="est-row"><span>Estimate</span><b>${amt ? '$' + amt.toFixed(2) : '—'}</b></div>
      <div class="est-row"><span>Reminders sent</span><b>${n} of ${max}</b></div>
      <div class="est-row"><span>Next reminder</span><b>${n >= max ? 'Done — decide won or lost' : (due ? _formatDate(due) : 'today')}</b></div>
      ${job.lastFollowUpAt ? `<div class="est-row"><span>Last reminder</span><b>${_esc(_formatWhen(job.lastFollowUpAt))}</b></div>` : ''}
      ${Auth.canEditAllJobs() ? `<button class="btn btn-success btn-full est-win" onclick="App.winEstimate('${job.jobId}')">&#10003; Won — book it</button>` : ''}
    </div>`;
  }

  // ══════════════════════════════════════════════════════════
  // SYNC
  // ══════════════════════════════════════════════════════════

  async function syncAll() {
    if (SyncManager.isSyncing()) { showToast('Sync already in progress', 'info'); return; }

    // Force-mark ALL jobs as pending so they all get pushed regardless of prior sync status
    const allJobs = DB.getJobs();
    allJobs.forEach(j => DB.saveJob({ ...j, syncStatus: 'pending' }));

    const syncBtn = document.getElementById('btn-sync');
    if (syncBtn) syncBtn.classList.add('syncing');
    showToast(`Syncing ${allJobs.length} jobs to Google Sheets...`, 'info');

    try {
      const result = await SyncManager.syncAll();
      if (result.success) {
        showToast(`Synced ${result.synced || 0} jobs to Google Sheets`, 'success');
      } else {
        showToast(result.error || 'Sync failed — check Apps Script URL in Settings', 'error');
      }
    } catch (e) {
      showToast('Sync error — check Apps Script URL in Settings', 'error');
      console.warn('syncAll error:', e.message);
    } finally {
      if (syncBtn) syncBtn.classList.remove('syncing');
    }
  }

  async function testSync() {
    showToast('Testing connection...', 'info');
    try {
      const result = await SyncManager.testConnection();
      if (result.success) {
        showToast('Connection successful!', 'success');
      } else {
        showToast(result.error || 'Connection failed', 'error');
      }
    } catch (e) {
      showToast('Connection test failed — check Apps Script URL', 'error');
    }
  }

  // ══════════════════════════════════════════════════════════
  // DATA MANAGEMENT
  // ══════════════════════════════════════════════════════════

  function exportData() {
    const data = DB.exportAll();
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `onpoint-backup-${_todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Backup exported', 'success');
  }

  async function forceClearCache() {
    showToast('Clearing cache...', 'info');

    try {
      // Save auth tokens before clearing
      const magicToken = localStorage.getItem('magic_token');
      const stayLoggedIn = localStorage.getItem('stay_logged_in');

      // Clear localStorage and sessionStorage
      localStorage.clear();
      sessionStorage.clear();

      // Restore auth tokens so user stays logged in
      if (magicToken) localStorage.setItem('magic_token', magicToken);
      if (stayLoggedIn) localStorage.setItem('stay_logged_in', stayLoggedIn);

      // Clear IndexedDB if exists
      try {
        indexedDB.deleteDatabase('offline_queue');
      } catch (e) {
        console.error('IndexedDB clear failed:', e);
      }

      // Clear service worker cache
      if ('caches' in window) {
        const cacheNames = await caches.keys();
        await Promise.all(cacheNames.map(name => caches.delete(name)));
      }

      showToast('✅ Cache cleared! Reloading...', 'success');

      // Hard reload to get fresh data
      setTimeout(() => {
        window.location.href = window.location.href.split('#')[0];
        window.location.reload(true);
      }, 500);
    } catch (error) {
      console.error('Force clear failed:', error);
      showToast('❌ Clear failed, trying simpler reload...', 'error');
      setTimeout(() => window.location.reload(true), 500);
    }
  }

  function clearAllData() {
    showConfirm({
      icon: '&#9888;',
      title: 'Clear ALL Data?',
      message: 'This will permanently delete all jobs and settings from your device. Jobs in the database will remain.',
      okLabel: 'Clear Everything',
      onOk: async () => {
        await forceClearCache();
      }
    });
  }

  // ══════════════════════════════════════════════════════════
  // MODAL SYSTEM
  // ══════════════════════════════════════════════════════════

  function showModal(modalId) {
    const overlay = document.getElementById('modal-overlay');
    const modal   = document.getElementById(modalId);
    if (!overlay || !modal) return;

    // Hide all modals first
    document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden'));

    overlay.classList.remove('hidden');
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function closeModal() {
    document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden'));
    const overlay = document.getElementById('modal-overlay');
    if (overlay) overlay.classList.add('hidden');
    document.body.style.overflow = '';

    // Reset close-job modal title
    const title = document.querySelector('#modal-close-job .modal-title');
    if (title) title.textContent = 'Close Job';
  }

  function showConfirm({ icon, title, message, okLabel = 'Confirm', okClass = 'btn-danger', onOk }) {
    _state.confirmCallback = onOk;

    document.getElementById('confirm-icon').innerHTML  = icon || '&#9888;';
    document.getElementById('confirm-title').textContent = title || 'Confirm?';
    document.getElementById('confirm-msg').textContent   = message || '';

    const okBtn = document.getElementById('confirm-ok-btn');
    if (okBtn) {
      okBtn.textContent = okLabel;
      okBtn.className   = `btn ${okClass}`;
      okBtn.onclick = () => {
        if (_state.confirmCallback) _state.confirmCallback();
        closeModal();
      };
    }

    showModal('modal-confirm');
  }

  // ══════════════════════════════════════════════════════════
  // TOAST SYSTEM
  // ══════════════════════════════════════════════════════════

  function showToast(message, type = 'info', duration = 3000) {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.classList.add('toast-out');
      setTimeout(() => toast.remove(), 200);
    }, duration);
  }

  // ══════════════════════════════════════════════════════════
  // FORMATTING UTILITIES
  // ══════════════════════════════════════════════════════════

  function _fmt(amount) {
    if (isNaN(amount)) return '$0';
    return '$' + amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function _formatDate(dateStr) {
    if (!dateStr) return '';
    try {
      // Parse as local date (avoid UTC offset issues)
      const [y, m, d] = (dateStr.includes('T') ? dateStr.split('T')[0] : dateStr).split('-').map(Number);
      const date = new Date(y, m - 1, d);
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    } catch (e) { return dateStr; }
  }

  // Dispatch/copy messages: always name the day, and call out Today / Tomorrow
  // so a tech reading it on their phone knows immediately when to show up.
  function _formatDispatchDate(dateStr) {
    if (!dateStr) return 'TBD';
    try {
      const base = dateStr.includes('T') ? dateStr.split('T')[0] : dateStr;
      const [y, m, d] = base.split('-').map(Number);
      if (!y || !m || !d) return dateStr;
      const date = new Date(y, m - 1, d);
      const weekday = date.toLocaleDateString('en-US', { weekday: 'long' });
      const pretty = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

      const today = new Date(); today.setHours(0,0,0,0);
      const target = new Date(y, m - 1, d); target.setHours(0,0,0,0);
      const diffDays = Math.round((target - today) / 86400000);

      if (diffDays === 0) return 'TODAY (' + weekday + ') - ' + pretty;
      if (diffDays === 1) return 'TOMORROW (' + weekday + ') - ' + pretty;
      return weekday + ', ' + pretty;
    } catch (e) { return dateStr; }
  }

  function _formatDateLong(date) {
    return date.toLocaleDateString('en-US', { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });
  }

  function _formatTime(timeStr) {
    if (!timeStr) return '';
    try {
      // Handle time window format (e.g., "14-16" → "2-4 PM")
      if (timeStr.includes('-')) {
        const [start, end] = timeStr.split('-').map(Number);
        const startAmpm = start >= 12 ? 'PM' : 'AM';
        const endAmpm = end >= 12 ? 'PM' : 'AM';
        const start12 = start > 12 ? start - 12 : start === 0 ? 12 : start;
        const end12 = end > 12 ? end - 12 : end === 0 ? 12 : end;

        // Show AM/PM on both if they differ, otherwise just at the end
        if (startAmpm !== endAmpm) {
          return `${start12} ${startAmpm}-${end12} ${endAmpm}`;
        } else {
          return `${start12}-${end12} ${endAmpm}`;
        }
      }

      // Backward compatibility: handle old "HH:MM" format
      const [h, m] = timeStr.split(':').map(Number);
      const ampm = h >= 12 ? 'PM' : 'AM';
      const h12  = h > 12 ? h - 12 : h === 0 ? 12 : h;
      return `${h12}:${String(m).padStart(2,'0')} ${ampm}`;
    } catch (e) { return timeStr; }
  }

  function _todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }

  function _daysAgoStr(n) {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }

  function _monthStartStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`;
  }

  function _thisWeekSundayStr() {
    const d = new Date();
    const dayOfWeek = d.getDay(); // 0 = Sunday, 1 = Monday, etc.
    d.setDate(d.getDate() - dayOfWeek); // Go back to most recent Sunday
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }

  function _initials(name) {
    if (!name) return '?';
    return name.split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase();
  }

  function _buildWhatsAppJobText(job) {
    const settings  = DB.getSettings();
    const tech      = job.assignedTechId ? settings.technicians.find(t => t.id === job.assignedTechId) : null;
    const total     = parseFloat(job.jobTotal) || parseFloat(job.estimatedTotal) || 0;
    const address   = [job.address, job.city, job.state, job.zip].filter(Boolean).join(', ');
    const ref       = (job.jobId || '').slice(-6).toUpperCase();

    const lines = ['*JOB DETAILS*'];
    if (ref) lines.push(`Ref #${ref}`);
    lines.push('');

    lines.push('*Customer*');
    lines.push(job.customerName || '—');
    if (job.phone) lines.push(job.phone);
    if (address) {
      lines.push('');
      lines.push('*Address*');
      lines.push(address);
    }

    if (job.scheduledDate) {
      lines.push('');
      lines.push('*Schedule*');
      lines.push(`${_formatDate(job.scheduledDate)}${job.scheduledTime ? '  ·  ' + _formatTime(job.scheduledTime) : ''}`);
    }

    if (job.description) {
      lines.push('');
      lines.push('*Job*');
      lines.push(job.description);
    }
    if (job.notes) {
      lines.push('');
      lines.push('*Notes*');
      lines.push(job.notes);
    }
    if (job.closingDetails) {
      lines.push('');
      lines.push('*Details*');
      lines.push(job.closingDetails);
    }

    if (job.status === 'paid') {
      const jobTotal = parseFloat(job.jobTotal) || 0;
      const parts = parseFloat(job.partsCost) || 0;
      lines.push('');
      if (jobTotal > 0) {
        lines.push('*Job Total*');
        lines.push(`$${jobTotal.toFixed(2)}`);
      }
      if (parts > 0) {
        lines.push('');
        lines.push('*Parts*');
        lines.push(`$${parts.toFixed(2)}`);
      }
    } else {
      if (total > 0) {
        lines.push('');
        lines.push('*Est. Total*');
        lines.push(`$${total.toFixed(2)}`);
      }
      if (tech) {
        lines.push('');
        lines.push('*Tech*');
        lines.push(tech.name);
      }
    }

    return lines.join('\n');
  }

  // Every WhatsApp button goes through here. On the phone it uses the whatsapp://
  // scheme instead of https://wa.me: iOS has no "default WhatsApp" setting, and with
  // both apps installed wa.me opens the personal app first while whatsapp:// opens
  // WhatsApp Business first (operator 2026-09-21: dispatch should default to Business).
  // Desktop keeps wa.me, which also works with no app installed.
  function _waUrl(phone, text) {
    const p = String(phone || '').replace(/\D/g, '');
    const t = encodeURIComponent(text || '');
    if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) {
      return 'whatsapp://send?' + (p ? 'phone=' + p + '&' : '') + 'text=' + t;
    }
    return 'https://wa.me/' + p + '?text=' + t;
  }
  window.waUrl = _waUrl;   // balance.js shares it

  // Clean a phone number to E.164-style digits for wa.me URLs
  function _cleanPhoneForWA(phone) {
    if (!phone) return null;
    const digits = phone.replace(/\D/g, '');
    if (digits.length === 10) return '1' + digits;        // US number — prepend country code
    if (digits.length === 11 && digits[0] === '1') return digits; // already has +1
    if (digits.length > 7) return digits;                 // international — pass as-is
    return null;
  }

  // Tech dispatch message — sent to assigned technician's WhatsApp.
  // Clean, professional layout: no brand header, no divider art, no emoji
  // clutter. Section labels in bold, content underneath, blank line gaps.
  // Remove phone-like number sequences (used for 50% dispatch privacy)
  function _scrubPhones(t){
    return String(t||'').replace(/(\+?\d[\d().\-\s]{7,}\d)/g, '[hidden]');
  }

  // ── CLOSING SUMMARY — what the tech owes the company, the split, and Zelle ──
  function _buildClosingMsg(job) {
    const settings = DB.getSettings();
    const tech = job.assignedTechId ? (settings.technicians || []).find(t => t.id === job.assignedTechId) : null;
    const calc = _jobCalc(job) || {};
    const ref = (job.jobId || '').slice(-6).toUpperCase();
    const money = (n) => '$' + (Number(n) || 0).toFixed(2);

    const techCut = Number(calc.techPayout) || 0;
    const companyCut = (Number(calc.ownerPayout) || 0) + (Number(calc.contractorFee) || 0);
    const collected = Number(calc.jobTotal) || 0;
    const parts = Number(calc.partsCost) || 0;
    // If the tech collected the money, they owe the company its share.
    const owed = companyCut;

    const lines = ['*JOB CLOSING*'];
    if (ref) lines.push('Ref #' + ref);
    lines.push('');

    lines.push('*Customer*');
    lines.push(job.customerName || '—');
    const addr = [job.address, job.city, job.state, job.zip].filter(Boolean).join(', ');
    if (addr) lines.push(addr);
    if (job.scheduledDate) lines.push(_formatDispatchDate(job.scheduledDate));
    lines.push('');

    lines.push('*Collected*');
    lines.push('Total: ' + money(collected));
    if (parts > 0) {
      lines.push('Parts: -' + money(parts));
      lines.push('Net: ' + money(collected - parts));
    }
    if (job.paymentMethod) lines.push('Paid by: ' + String(job.paymentMethod).toUpperCase());
    lines.push('');

    lines.push('*Split*');
    lines.push((tech ? tech.name : 'Tech') + ' (' + (Number(calc.techPercent) || 0) + '%): ' + money(techCut));
    lines.push('Company: ' + money(companyCut));
    lines.push('');

    lines.push('*TECH OWES COMPANY: ' + money(owed) + '*');

    const ownerZelle = settings.ownerZelle || '';
    if (ownerZelle) {
      lines.push('');
      lines.push('*Send via Zelle to:*');
      lines.push(ownerZelle);
    }
    return lines.join('\n');
  }

  // Closing sheet: send on WhatsApp or copy the same text
  function openClosingSheet(jobId) {
    if (!Auth.isAdminOrDisp()) return;
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }
    const ex = document.getElementById('dispatch-choice-overlay');
    if (ex) ex.remove();
    const ov = document.createElement('div');
    ov.id = 'dispatch-choice-overlay';
    ov.className = 'dispatch-choice-overlay';
    ov.addEventListener('click', (e) => { if (e.target === ov) ov.remove(); });
    const sheet = document.createElement('div');
    sheet.className = 'dispatch-choice-sheet';
    const calc = _jobCalc(job) || {};
    const owed = (Number(calc.ownerPayout) || 0) + (Number(calc.contractorFee) || 0);
    sheet.innerHTML =
      '<div class="dispatch-choice-handle"></div>' +
      '<div class="dispatch-choice-title">Closing — ' + _esc(job.customerName || '') + '</div>' +
      '<div class="dispatch-choice-sub">Tech owes company <b>$' + owed.toFixed(2) + '</b></div>' +
      '<button class="dispatch-choice-btn" id="cl-wa"><b>WhatsApp</b><span>Send the closing summary</span></button>' +
      '<button class="dispatch-choice-btn" id="cl-copy"><b>Copy</b><span>Copy the summary to paste anywhere</span></button>' +
      '<button class="dispatch-choice-cancel" id="cl-cancel">Cancel</button>';
    ov.appendChild(sheet);
    document.body.appendChild(sheet.parentElement === ov ? ov : ov);
    sheet.querySelector('#cl-wa').addEventListener('click', () => {
      const msg = _buildClosingMsg(job);
      const o = document.getElementById('dispatch-choice-overlay'); if (o) o.remove();
      window.open(_waUrl('', msg), '_blank', 'noopener,noreferrer');
    });
    sheet.querySelector('#cl-copy').addEventListener('click', () => {
      const msg = _buildClosingMsg(job);
      const o = document.getElementById('dispatch-choice-overlay'); if (o) o.remove();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(msg)
          .then(() => showToast('Closing summary copied', 'success'))
          .catch(() => showToast('Copy failed', 'error'));
      } else showToast('Clipboard not available', 'error');
    });
    sheet.querySelector('#cl-cancel').addEventListener('click', () => {
      const o = document.getElementById('dispatch-choice-overlay'); if (o) o.remove();
    });
  }

  function _buildWhatsAppTechDispatchMsg(job, mode) {
    // 50% = for a sub deciding on the job: what it is, where (city + ZIP), when. Nothing else -
    // no header, name, street, phone, notes or payout (operator 2026-09-15). Exactly 3 lines:
    // city + ZIP / date + time / service in WhatsApp bold (joined to one line so *...* holds).
    if (mode === 'half') {
      // Just "TODAY" / "TOMORROW"; the full date only when it's further out.
      const day = job.scheduledDate ? _formatDispatchDate(job.scheduledDate) : '';
      const when = [(/^(TODAY|TOMORROW)\b/.exec(day) || [day])[1] || day,
                    job.scheduledTime ? _formatTime(job.scheduledTime) : ''].filter(Boolean).join('  ·  ');
      const service = String(job.description ? _scrubPhones(job.description) : '')
        .replace(/\*/g, '').replace(/\s*\n\s*/g, ' ').trim();
      return [
        [job.city, [job.state, job.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '), // "Landing, NJ 07850"
        when,
        service ? '*' + service + '*' : ''
      ].filter(Boolean).join('\n\n'); // blank line between each (operator 2026-09-15)
    }
    const fullAddress = [job.address, job.city, job.state, job.zip].filter(Boolean).join(', ') || 'See job details';
    const dateLine = job.scheduledDate ? _formatDispatchDate(job.scheduledDate) : 'TBD';
    const timeLine = job.scheduledTime ? _formatTime(job.scheduledTime) : 'TBD';
    const ref = (job.jobId || '').slice(-6).toUpperCase();

    const lines = [
      '*NEW JOB ASSIGNMENT*',
    ];
    if (ref) lines.push(`Ref #${ref}`);
    lines.push('');

    lines.push('*Customer*');
    lines.push(job.customerName || '—');
    if (job.phone) lines.push(job.phone);
    lines.push('');

    lines.push('*Address*');
    lines.push(fullAddress);
    lines.push('');

    lines.push('*Schedule*');
    lines.push(`${dateLine}${timeLine && timeLine !== 'TBD' ? '  ·  ' + timeLine : ''}`);

    if (job.description) {
      lines.push('');
      lines.push('*Description*');
      lines.push(job.description);
    }

    if (job.notes) {
      lines.push('');
      lines.push('*Notes*');
      lines.push(job.notes);
    }

    // Always recompute so tech sees the correct cut even if storage has stale split
    const _calcTd = _jobCalc(job);
    const techPayout = _calcTd ? (_calcTd.techPayout || _calcTd.contractorFee) : 0;
    if (techPayout > 0) {
      lines.push('');
      lines.push('*Your Payout*');
      lines.push(`$${techPayout.toFixed(2)}`);
    }

    lines.push('');
    lines.push('K?');

    return lines.join('\n');
  }

  // Open WhatsApp with job details (user chooses recipient)
  // Dispatch choice: 100% (full) vs 50% (city+zip only, no phone) — for subcontractors
  function openDispatchModal(jobId, action) {
    if (!Auth.isAdminOrDisp()) return;
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }
    const ex = document.getElementById('dispatch-choice-overlay');
    if (ex) ex.remove();
    const ov = document.createElement('div');
    ov.id = 'dispatch-choice-overlay';
    ov.className = 'dispatch-choice-overlay';
    ov.addEventListener('click', (e) => { if (e.target === ov) ov.remove(); });
    const sheet = document.createElement('div');
    sheet.className = 'dispatch-choice-sheet';
    sheet.innerHTML =
      '<div class="dispatch-choice-handle"></div>' +
      '<div class="dispatch-choice-title">' + (action === 'copy' ? 'Copy ' : 'Dispatch ') + _esc(job.customerName || '') + '</div>' +
      '<div class="dispatch-choice-sub">How much detail to send?</div>' +
      '<button class="dispatch-choice-btn" id="dc-full"><b>100%</b><span>Full details — address &amp; phone</span></button>' +
      '<button class="dispatch-choice-btn" id="dc-half"><b>50%</b><span>Description, city, ZIP &amp; date only</span></button>' +
      '<button class="dispatch-choice-cancel" id="dc-cancel">Cancel</button>';
    ov.appendChild(sheet);
    document.body.appendChild(ov);
    sheet.querySelector('#dc-full').addEventListener('click', () => _doDispatch(jobId, 'full', action));
    sheet.querySelector('#dc-half').addEventListener('click', () => _doDispatch(jobId, 'half', action));
    sheet.querySelector('#dc-cancel').addEventListener('click', () => ov.remove());
  }
  function _doDispatch(jobId, mode, action) {
    const o = document.getElementById('dispatch-choice-overlay');
    if (o) o.remove();
    if (action === 'copy') copyJobDetails(jobId, mode); else openWhatsApp(jobId, mode);
  }

  function openWhatsApp(jobId, mode) {
    if (!Auth.isAdminOrDisp()) return;
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }

    // Build message with job details
    // For paid jobs, use full breakdown; otherwise use tech dispatch message
    const msg = job.status === 'paid'
      ? _buildWhatsAppJobText(job)
      : _buildWhatsAppTechDispatchMsg(job, mode);

    // Open WhatsApp with pre-filled message (user chooses recipient)
    window.open(_waUrl('', msg), '_blank', 'noopener,noreferrer');
    _stampDispatched(jobId);
  }

  // Copy the identical dispatch message to the clipboard — same text openWhatsApp()
  // sends, just delivered by paste-into-SMS instead of WhatsApp. Two delivery
  // paths, one message body, so the tech never gets inconsistent details.
  function copyJobDetails(jobId, mode) {
    if (!Auth.isAdminOrDisp()) return;
    const job = DB.getJobById(jobId);
    if (!job) { showToast('Job not found', 'error'); return; }

    const msg = job.status === 'paid'
      ? _buildWhatsAppJobText(job)
      : _buildWhatsAppTechDispatchMsg(job, mode);

    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      showToast('Clipboard not available on this browser', 'error');
      return;
    }

    navigator.clipboard.writeText(msg)
      .then(() => { showToast('Copied — paste into a text message', 'success'); _stampDispatched(jobId); })
      .catch(() => showToast('Copy failed', 'error'));
  }

  function _esc(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g,  '&amp;')
      .replace(/</g,  '&lt;')
      .replace(/>/g,  '&gt;')
      .replace(/"/g,  '&quot;')
      .replace(/'/g,  '&#39;');
  }

  function _setText(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = val ?? '';
  }

  function _setVal(id, val) {
    const el = document.getElementById(id);
    if (el) el.value = val ?? '';
  }

  // ══════════════════════════════════════════════════════════
  // PUBLIC API
  // ══════════════════════════════════════════════════════════

  // Public boot entry point — sets up auth and wires session listener
  async function init() {
    // Remove app shell immediately
    _removeAppShell();

    const currentUser = await Auth.init(async (user) => {
      if (user) {
        if (_firstSetupInProgress) return;
        console.log('[App] User authenticated, calling _onAuthenticated');
        await _onAuthenticated();
      } else {
        // No user - show magic link input instead of error
        console.warn('[App] No user - showing magic link input');
        _showMagicLinkInput();
      }
    });

    if (currentUser) {
      console.log('[App] Current user exists, calling _onAuthenticated');
      await _onAuthenticated();
    } else {
      // Show magic link input
      _showMagicLinkInput();
    }
  }

  function _showMagicLinkInput() {
    document.body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:center;min-height:100vh;background:#1a1a2e;padding:20px">
        <div style="max-width:400px;width:100%;text-align:center">
          <img src="assets/logo.jpg" alt="Logo" style="width:120px;height:120px;border-radius:50%;margin-bottom:24px;box-shadow:0 4px 12px rgba(0,0,0,0.3)">
          <h1 style="color:#fff;margin-bottom:12px;font-size:24px">Welcome to On Point CRM</h1>
          <p style="color:#aaa;margin-bottom:32px;font-size:14px">Enter your login code or paste your link</p>
          <input type="text" id="magic-link-input" placeholder="DISPATCHER-A1B2 or paste full link"
            style="width:100%;padding:14px;border:2px solid #333;border-radius:8px;background:#16213e;color:#fff;font-size:14px;margin-bottom:16px;box-sizing:border-box"
            autocomplete="off" autocapitalize="off">
          <button id="magic-link-btn"
            style="width:100%;padding:14px;background:#0066ff;color:#fff;border:none;border-radius:8px;font-size:16px;font-weight:600;cursor:pointer">
            Continue
          </button>
          <p style="color:#666;margin-top:24px;font-size:12px">Don't have a code? Contact your administrator</p>
        </div>
      </div>
    `;

    const input = document.getElementById('magic-link-input');
    const btn = document.getElementById('magic-link-btn');

    const processLink = () => {
      let inputValue = input.value.trim();
      if (!inputValue) return;

      let token = inputValue;

      // If input contains URL with #token= or token=, extract just the token
      if (inputValue.includes('#token=')) {
        token = inputValue.split('#token=')[1].split('&')[0];
      } else if (inputValue.includes('token=') && inputValue.includes('http')) {
        token = inputValue.split('token=')[1].split('&')[0];
      }

      if (token) {
        console.log('[App] Login code/token:', token.substring(0, 10) + '...');
        // Store in all locations
        localStorage.setItem('magic_token', token);
        localStorage.setItem('onpoint-pwa-auth-magic_token', token);
        localStorage.setItem('onpoint-web-auth-magic_token', token);
        sessionStorage.setItem('magic_token', token);
        // Reload to trigger auth
        window.location.reload();
      } else {
        alert('Please enter your login code or paste your full link.');
      }
    };

    btn.onclick = processLink;
    input.onkeypress = (e) => { if (e.key === 'Enter') processLink(); };
    input.focus();
  }

  let _setupCheckInProgress = false;
  async function _checkAndShowFirstSetup() {
    if (_setupCheckInProgress) return; // prevent duplicate call from auth callback + init()
    _setupCheckInProgress = true;
    // Show login screen immediately so the app shell disappears < 2s
    // then asynchronously check if first-admin setup is needed and swap if so
    _removeAppShell();
    LoginScreen.show();
    try {
      const needed = await Auth.checkFirstSetupNeeded();
      if (needed) {
        LoginScreen.hide();
        SetupScreen.show();
      }
      // else: login screen is already showing — nothing to do
    } catch (_e) {
      // Login screen is already showing — swallow error silently
    }
  }

  function setFirstSetupInProgress(v) {
    _firstSetupInProgress = v;
  }

  async function completeFirstSetup() {
    _firstSetupInProgress = false;
    SetupScreen.hide();
    await _onAuthenticated();
  }
  async function showDispatcherPermissions(userId) {
    if (!Auth.isAdmin()) return;
    const modal = document.getElementById('dispatcher-permissions-modal');
    if (!modal) return;

    document.getElementById('dp-user-id').value = userId;

    // Get current user's permissions
    const { data: profile } = await SupabaseClient
      .from('profiles')
      .select('allowed_lead_sources')
      .eq('id', userId)
      .single();

    const allowed = profile?.allowed_lead_sources || [];

    // Get all lead sources + always include "Direct" (owner's leads)
    const settings = DB.getSettings();
    const leadSources = settings.leadSources || [];

    const list = document.getElementById('dp-lead-sources-list');
    // First add "Direct" option (stored as "my_lead" in database)
    let html = `
      <label class="checkbox-label" style="padding:12px;margin:4px 0;background:var(--color-surface-2);border-radius:8px">
        <input type="checkbox" value="my_lead" ${allowed.includes('my_lead') ? 'checked' : ''}>
        <span>Direct</span>
      </label>
    `;
    // Then add all other lead sources
    html += leadSources.map(ls => `
      <label class="checkbox-label" style="padding:12px;margin:4px 0;background:var(--color-surface-2);border-radius:8px">
        <input type="checkbox" value="${_esc(ls.name)}" ${allowed.includes(ls.name) ? 'checked' : ''}>
        <span>${_esc(ls.name)}</span>
      </label>
    `).join('');
    list.innerHTML = html;

    modal.classList.remove('hidden');
  }

  async function saveDispatcherPermissions() {
    if (!Auth.isAdmin()) return;
    const userId = document.getElementById('dp-user-id')?.value;
    if (!userId) return;

    const checkboxes = document.querySelectorAll('#dp-lead-sources-list input[type="checkbox"]:checked');
    const allowedSources = Array.from(checkboxes).map(cb => cb.value);

    try {
      await SupabaseClient
        .from('profiles')
        .update({
          allowed_lead_sources: allowedSources,
          assigned_lead_source: allowedSources.length > 0 ? allowedSources[0] : null
        })
        .eq('id', userId);

      showToast('Permissions updated', 'success');
      closeModal();
      _renderAdminUsersSection();
    } catch (e) {
      showToast('Failed to update permissions: ' + (e.message || 'unknown error'), 'error');
    }
  }


  // ══════════════════════════════════════════════════════════
  // RECONNECT - Re-subscribe to realtime channels
  // ══════════════════════════════════════════════════════════

  async function onReconnect() {
    console.log('[App] Reconnecting - re-subscribing to channels...');

    // Re-sync data from server
    await DB.syncJobsFromRemote();
    renderDashboard();
    renderJobList();

    // Channels should auto-reconnect via Supabase client
    // Just sync any queued offline operations
    if (window.OfflineQueue) {
      await OfflineQueue.sync();
    }

    console.log('[App] Reconnection complete');
  }

  // ══════════════════════════════════════════════════════════════
  // POINTY — On Point AI assistant (chat). One Haiku call per message.
  // Proposes actions; NOTHING writes to the DB until the operator taps Confirm.
  // ══════════════════════════════════════════════════════════════
  let _pointyPending = {};
  let _pointyHistory = [];
  let _pointySeq = 0;

  // Normalize a free-text time (e.g. "8-9 am", "12:00 PM - 2 PM") into the app's
  // canonical 24h window "HH-HH". Returns '' if no time is present.
  function _normTimeWindow(str){
    if(!str) return '';
    const s = String(str).toLowerCase().replace(/[\u2013\u2014]/g,'-');
    const re = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/g;
    const toks = []; let m;
    while((m = re.exec(s)) && toks.length < 2){ toks.push({ h: parseInt(m[1],10), ap: m[3]||null }); }
    if(!toks.length) return '';
    const ap = (toks.find(t=>t.ap)||{}).ap || null;
    // No am/pm written: 1-5 is afternoon ("2-5" = 2-5 PM), 6-11 morning - same rule as parser.js _to24Ambiguous.
    const conv = (t)=>{ let h=t.h; const a=t.ap||ap; if(a==='pm'&&h<12)h+=12; if(a==='am'&&h===12)h=0; if(!a&&h>=1&&h<=5)h+=12; return h; };
    let x = conv(toks[0]);
    let y = toks[1] ? conv(toks[1]) : x+2;
    if(!Number.isFinite(x)) return '';
    if(Number.isFinite(y) && y<=x && y+12>x && y+12<=23) y += 12; // "11am-2" -> 11-14
    if(!Number.isFinite(y) || y<=x) y = x+2;
    x=Math.max(0,Math.min(23,x)); y=Math.max(0,Math.min(23,y));
    return String(x).padStart(2,'0')+'-'+String(y).padStart(2,'0');
  }

  function _pointyEl() { return document.getElementById('pointy-messages'); }

  // "zohar" -> the ZOHAR BH technician: exact name first, then a name that contains it.
  function _pointyFindTech(name, techs){
    const want = String(name || '').toLowerCase().trim();
    if (!want) return null;
    const list = techs || [];
    return list.find(t => (t.name || '').toLowerCase() === want)
      || list.find(t => (t.name || '').toLowerCase().includes(want)) || null;
  }

  function _pointyFmt(t){ return _esc(String(t||'')).replace(/\*\*(.+?)\*\*/g,'<b>$1</b>').replace(/(^|<br>|\n)\s*[\-\u2022]\s*/g,'$1&bull; ').replace(/\n/g,'<br>'); }

  function _pointyAppend(role, html) {
    const box = _pointyEl(); if (!box) return null;
    const wrap = document.createElement('div');
    wrap.className = 'pointy-msg ' + (role === 'user' ? 'pointy-user' : 'pointy-bot');
    wrap.innerHTML = role === 'user'
      ? `<div class="pointy-bubble">${_esc(html)}</div>`
      : `<div class="pointy-avatar">&#10022;</div><div class="pointy-bubble">${html}</div>`;
    box.appendChild(wrap);
    box.scrollTop = box.scrollHeight;
    return wrap;
  }

  async function pointySend() {
    const input = document.getElementById('pointy-input');
    const msg = input?.value?.trim();
    if (!msg) return;
    input.value = ''; input.style.height = 'auto';
    _pointyAppend('user', msg);
    _pointyHistory.push({ role:'user', text: msg });
    const typing = _pointyAppend('bot', '<span class="pointy-typing">Pointy is thinking&hellip;</span>');

    try {
      const session = await SupabaseClient.auth.getSession();
      const token = session?.data?.session?.access_token;
      if (!token) throw new Error('Please sign in again');

      // send a compact list of current jobs so Pointy can match by name
      // Open/estimate jobs first so the cap never drops the ones Pointy is asked about.
      const _rank = j => (j.status === 'closed' || j.status === 'paid' || j.status === 'lost') ? 1 : 0;
      const jobs = (DB.getJobs() || [])
        .filter(j => j.status !== 'archived')
        .sort((a, b) => _rank(a) - _rank(b))
        .slice(0, 150)
        .map(j => { const o = { jobId:j.jobId, customerName:j.customerName, status:j.status, tech:j.assignedTechName, found:j.leadChannel || undefined, date:j.scheduledDate, created:(j.createdAt||'').slice(0,10), phone:j.phone }; if (Auth.isAdmin() && (j.status==='paid'||j.status==='closed')) o.total = j.jobTotal; return o; });

      const res = await fetch('/api/ai-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify({ message: msg, jobs, techs: (DB.getSettings().technicians || []).map(t => t.name), history: _pointyHistory.slice(-6) })
      });
      const data = await res.json().catch(() => ({}));
      typing?.remove();
      if (!res.ok) throw new Error(data.error || 'Pointy had a problem');
      _pointyRenderAction(data);
    } catch (e) {
      typing?.remove();
      _pointyAppend('bot', _esc(e.message || 'Something went wrong'));
    }
  }

  // "2026-09-20" -> "Sun, Sep 20": a bare ISO date hid Pointy's wrong-weekday mistakes.
  function _pointyDay(iso) {
    const [y, m, d] = String(iso || '').split('-').map(Number);
    if (!y || !m || !d) return String(iso || '');
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function _pointyRenderAction(data) {
    try { if (data && data.action && data.action !== 'chat') { _pointyHistory.push({ role:'assistant', text: '[proposed ' + data.action + ']' }); } } catch(e){}
    const a = data.action, p = data.params || {};
    if (a === 'chat' || !a) { _pointyHistory.push({ role:'assistant', text: (data.reply||'') });
      _pointyAppend('bot', _pointyFmt(data.reply || "I can add a job, close one, mark it lost, or answer questions about your jobs.")); return; }

    const id = ++_pointySeq;
    _pointyPending[id] = { action: a, params: p };
    let title = '', body = '';

    if (a === 'add_job') {
      title = 'Add job';
      body = `<b>${_esc(p.customerName||'?')}</b>` +
        (p.phone ? ' · ' + _esc(p.phone) : '') +
        // "12 Main St, Pine Island, NY 10969" - shown whenever ANY part is known (a town
        // with no street used to hide the whole line, 2026-09-21)
        ((p.address || p.city || p.state || p.zip)
          ? `<br>${_esc([p.address, p.city].filter(Boolean).join(', ') + (p.state ? ', ' + p.state : '') + (p.zip ? ' ' + p.zip : ''))}` : '') +
        (p.scheduledDate ? `<br><b>${_esc(_pointyDay(p.scheduledDate))}</b> ${_esc(p.scheduledTime ? _formatTime(_normTimeWindow(p.scheduledTime)) : '')}` : '') +
        (p.description ? `<br><i>${_esc(p.description)}</i>` : '') +
        (p.techName ? (_pointyFindTech(p.techName, DB.getSettings().technicians)
          ? `<br>Tech: <b>${_esc(_pointyFindTech(p.techName, DB.getSettings().technicians).name)}</b>`
          : `<br><span class="pointy-warn">&#9888; No technician named ${_esc(p.techName)}. The job goes to you.</span>`) : '') +
        (p.leadChannel ? `<br>Found us on: <b>${_esc(p.leadChannel)}</b>` : '') +
        ((p.jobType || Pipeline.guessType(p.description || '')) ? `<br><span class="type-chip-static">${_esc(Pipeline.typeName(p.jobType || Pipeline.guessType(p.description || ''), DB.getSettings()))}</span>` : '');
    } else if (a === 'close_job') {
      const job = p.jobId ? DB.getJobById(p.jobId) : null;
      title = 'Close job';
      body = `<b>${_esc(p.customerName || (job&&job.customerName) || '?')}</b><br>` +
        `Total <b>$${Number(p.jobTotal||0).toFixed(2)}</b>` +
        (p.partsCost ? ` · Parts $${Number(p.partsCost).toFixed(2)}` : '') +
        ` · ${_esc(p.paymentMethod || 'cash')}` +
        (!p.jobId ? `<br><span class="pointy-warn">&#9888; I couldn't find that job — pick it in Jobs, or retype the exact name.</span>` : '');
    } else if (a === 'mark_lost') {
      title = 'Mark lost';
      body = `<b>${_esc(p.customerName||'?')}</b>` + (p.reason
          ? `<br>Reason: <b>${_esc(Pipeline.reasonName(Pipeline.reasonFromText(p.reason) || 'other', DB.getSettings()))}</b> <i>(${_esc(p.reason)})</i>`
          : '<br><span class="pointy-warn">No reason given &mdash; it will be filed as "Other".</span>') +
        (!p.jobId ? `<br><span class="pointy-warn">&#9888; Couldn't find that job — retype the exact name.</span>` : '');
    } else if (a === 'dispatch_job') {
      const d = (p.detail == 50) ? 50 : 100;
      title = 'Dispatch ' + d + '%';
      body = '<b>' + _esc(p.customerName||'?') + '</b><br>' +
        (d === 50 ? 'Description, city, ZIP &amp; date only' : 'Full details — address &amp; phone') +
        (!p.jobId ? '<br><span class="pointy-warn">&#9888; Couldn\'t find that job.</span>' : '');
    } else if (a === 'assign_tech') {
      title = 'Assign tech';
      body = '<b>' + _esc(p.customerName||'?') + '</b> &rarr; ' + _esc(p.techName||'?') +
        (!p.jobId ? '<br><span class="pointy-warn">&#9888; Couldn\'t find that job.</span>' : '');
    } else if (a === 'reopen_job') {
      title = 'Reopen job';
      body = '<b>' + _esc(p.customerName||'?') + '</b><br>Back to Open.' +
        (!p.jobId ? '<br><span class="pointy-warn">&#9888; Couldn\'t find that job.</span>' : '');
    } else if (a === 'delete_job') {
      title = '&#9888; Delete job';
      body = '<b>' + _esc(p.customerName||'?') + '</b><br><span class="pointy-warn">This permanently deletes the job.</span>' +
        (!p.jobId ? '<br><span class="pointy-warn">&#9888; Couldn\'t find that job.</span>' : '');
    } else if (a === 'add_note') {
      title = 'Add note';
      body = '<b>' + _esc(p.customerName||'?') + '</b><br><i>' + _esc(p.note||'') + '</i>' +
        (!p.jobId ? '<br><span class="pointy-warn">&#9888; Couldn\'t find that job.</span>' : '');
    } else if (a === 'add_tech') {
      title = 'Add technician';
      body = '<b>' + _esc(p.name||'?') + '</b>' + (p.percent!=null ? ' &middot; ' + Number(p.percent) + '% payout' : '');
    } else if (a === 'add_company') {
      title = 'Add company';
      body = '<b>' + _esc(p.name||'?') + '</b>' + (p.contractorPercent!=null ? ' &middot; takes ' + Number(p.contractorPercent) + '%' : '');
    } else if (a === 'mark_estimate') {
      title = 'Mark as Estimate';
      body = '<b>' + _esc(p.customerName||'?') + '</b><br>Moves to the Estimate list for follow-up.' +
        (!p.jobId ? '<br><span class="pointy-warn">&#9888; Couldn\'t find that job.</span>' : '');
    } else if (a === 'update_job') {
      const F = ['scheduledDate','scheduledTime','address','city','state','zip','description','notes','phone','leadChannel'];
      const ch = F.filter(k => p[k]).map(k => (k === 'leadChannel' ? 'found us on' : k.replace('scheduled','')) + ': ' + _esc(k === 'scheduledDate' ? _pointyDay(p[k]) : k === 'scheduledTime' ? _formatTime(_normTimeWindow(p[k])) : p[k])).join('<br>');
      title = 'Update job';
      body = '<b>' + _esc(p.customerName||'?') + '</b><br>' + (ch || 'No changes detected') +
        (!p.jobId ? '<br><span class="pointy-warn">&#9888; Couldn\'t find that job.</span>' : '');
    } else if (a === 'sync_sheets') {
      title = 'Sync to Google Sheets';
      body = 'Push all jobs to your connected sheet.';
    } else if (a === 'bulk_action') {
      const filter = p.filter || 'open';
      const ex = (p.excludeNames||[]).map(n => String(n).toLowerCase().trim()).filter(Boolean);
      const ids = p.includeJobIds||[];
      let match = (DB.getJobs()||[]).filter(j => {
        if (ids.length) return ids.includes(j.jobId);
        if (filter === 'all') return j.status !== 'lost' && j.status !== 'paid';
        if (filter === 'open') return ['new','scheduled','in_progress'].includes(j.status);
        if (filter === 'estimate') return j.status === 'follow_up';
        return j.status === filter;
      });
      if (ex.length) match = match.filter(j => !ex.some(n => (j.customerName||'').toLowerCase().includes(n)));
      title = '&#9888; Bulk action';
      _pointyPending[id].bulkJobs = match.map(j => j.jobId);
      body = `You asked to <b>${p.op==='mark_estimate'?'mark ESTIMATE':'mark LOST'}</b> <b>${match.length}</b> job(s)${ex.length?' (excluding '+_esc((p.excludeNames||[]).join(', '))+')':''}:<br>` +
        match.slice(0,15).map(j => '· ' + _esc(j.customerName)).join('<br>') +
        (match.length>15 ? `<br>…and ${match.length-15} more` : '') +
        `<br><span class="pointy-warn">This changes ${match.length} jobs at once. Are you sure?</span>`;
    }

    const NEEDS_ID = ['close_job','mark_lost','mark_estimate','update_job','dispatch_job','assign_tech','reopen_job','delete_job','add_note'];
    const canDo = (a === 'add_job') || (a === 'bulk_action') || (a === 'sync_sheets') || (a === 'add_tech') || (a === 'add_company') || (NEEDS_ID.includes(a) && p.jobId);
    const card = `<div class="pointy-card"><div class="pointy-card-t">${title}</div><div class="pointy-card-b">${body}</div>` +
      (canDo ? `<div class="pointy-card-actions"><button class="pointy-btn-cancel" onclick="App.pointyCancel(${id})">Cancel</button><button class="pointy-btn-do" onclick="App.pointyDo(${id})">${a==='bulk_action'?'Yes, do it':'Confirm'}</button></div>` : '') +
      `</div>`;
    _pointyAppend('bot', card);
  }

  function pointyCancel(id) { delete _pointyPending[id]; _pointyAppend('bot', 'Okay, cancelled.'); }

  const _POINTY_ADMIN_ONLY = ['add_tech','add_company','delete_job','bulk_action'];

  async function pointyDo(id) {
    const pend = _pointyPending[id]; if (!pend) return;
    if (_POINTY_ADMIN_ONLY.includes(pend.action) && !Auth.isAdmin()) {
      delete _pointyPending[id];
      _pointyAppend('bot', 'That one is owner-only.');
      return;
    }
    delete _pointyPending[id];
    const { action: a, params: p } = pend;
    try {
      if (a === 'add_job') {
        const settings = DB.getSettings();
        const owner = (settings.technicians||[]).find(t => t.isOwner);
        const tech = _pointyFindTech(p.techName, settings.technicians) || owner;
        const job = {
          jobId: DB.generateId(), status: 'scheduled', // no date = today (below), so always scheduled
          createdBy: Auth.getUser()?.id || null,
          customerName: p.customerName || '', phone: p.phone ? LeadParser.formatPhone(p.phone) : '',
          address: p.address||'', city: p.city||'', state: p.state || settings.defaultState || 'NY', zip: p.zip||'',
          // No date given = today, or the job never reaches the Schedule (operator 2026-09-16).
          scheduledDate: p.scheduledDate || _todayStr(), scheduledTime: _normTimeWindow(p.scheduledTime),
          description: p.description||'', notes: p.reference ? ('Ref: '+p.reference) : '',
          jobType: p.jobType || Pipeline.guessType(p.description || ''),
          rawLead: '', source: 'my_lead', leadChannel: p.leadChannel || '',
          assignedTechId: tech?.id || '', assignedTechName: tech?.name || '', isSelfAssigned: !!tech?.isOwner,
          techPercent: tech?.percent || 0, contractorName: '', contractorPct: 0, ownerPct: (tech && !tech.isOwner) ? 100 - (tech.percent || 0) : 100,
          estimatedTotal: 0, jobTotal: 0, partsCost: 0, taxAmount: 0, techPayout: 0, ownerPayout: 0, contractorFee: 0,
          paymentMethod: 'cash', photos: [], syncStatus: 'pending'
        };
        await DB.saveJob(job);
        try { SyncManager.queueJob(job.jobId); } catch(e){}
        _pointyAppend('bot', `&#9989; Added <b>${_esc(job.customerName)}</b>${(tech && !tech.isOwner) ? ' for ' + _esc(tech.name) : ''}.`);
        // So a follow-up like "add Zohar as technician" knows which job was just added.
        _pointyHistory.push({ role:'assistant', text: '[added job for ' + job.customerName + ', id:' + job.jobId + ', tech:' + (job.assignedTechName || 'none') + ']' });
      } else if (a === 'mark_lost') {
        const job = DB.getJobById(p.jobId); if (!job) throw new Error('Job not found');
        job.status = 'lost'; job.lostReason = Pipeline.reasonFromText(p.reason) || 'other'; job.lostNote = p.reason || ''; job.lostAt = new Date().toISOString();
        await DB.saveJob(job);
        _pointyAppend('bot', `&#9989; Marked <b>${_esc(job.customerName)}</b> as lost &mdash; ${_esc(Pipeline.reasonName(job.lostReason, DB.getSettings()))}.`);
      } else if (a === 'close_job') {
        const job = DB.getJobById(p.jobId); if (!job) throw new Error('Job not found');
        if (!job.scheduledDate) job.scheduledDate = _todayStr(); // closing a dateless job puts it on today
        const settings = DB.getSettings();
        const calc = PayoutEngine.calculate({
          jobTotal: Number(p.jobTotal)||0, partsCost: Number(p.partsCost)||0,
          techPercent: parseFloat(job.techPercent)||0, contractorPct: parseFloat(job.contractorPct)||0,
          taxOption: 'none', isSelfAssigned: job.isSelfAssigned,
          taxRateNY: settings.taxRateNY, taxRateNJ: settings.taxRateNJ
        });
        job.jobTotal = calc.jobTotal; job.partsCost = calc.partsCost;
        job.techPayout = calc.techPayout; job.ownerPayout = calc.ownerPayout; job.contractorFee = calc.contractorFee;
        job.paymentMethod = p.paymentMethod || 'cash'; job.status = 'paid';
        job.paidAt = new Date().toISOString(); job.closedBy = Auth.getUser()?.id || null;
        await DB.saveJob(job);
        try { SyncManager.queueJob(job.jobId); } catch(e){}
        _pointyAppend('bot', `&#9989; Closed <b>${_esc(job.customerName)}</b> — you keep <b>$${calc.ownerPayout.toFixed(2)}</b>, tech $${calc.techPayout.toFixed(2)}.`);
      } else if (a === 'dispatch_job') {
        openWhatsApp(p.jobId, (p.detail == 50) ? 'half' : 'full');
        _pointyAppend('bot', '&#9989; Opened WhatsApp (' + ((p.detail==50)?'50%':'100%') + ').');
      } else if (a === 'assign_tech') {
        const job = DB.getJobById(p.jobId); if (!job) throw new Error('Job not found');
        const st = DB.getSettings();
        const t = _pointyFindTech(p.techName, st.technicians);
        if (!t) throw new Error('No technician named ' + (p.techName||''));
        job.assignedTechId = t.id; job.assignedTechName = t.name;
        job.isSelfAssigned = !!t.isOwner; job.techPercent = t.percent || 0;
        await DB.saveJob(job);
        try { SyncManager.queueJob(job.jobId); } catch(e){}
        _pointyAppend('bot', '&#9989; <b>' + _esc(job.customerName) + '</b> assigned to ' + _esc(t.name) + '.');
      } else if (a === 'reopen_job') {
        const job = DB.getJobById(p.jobId); if (!job) throw new Error('Job not found');
        job.status = job.scheduledDate ? 'scheduled' : 'new';
        job.paidAt = null;
        await DB.saveJob(job);
        _pointyAppend('bot', '&#9989; <b>' + _esc(job.customerName) + '</b> reopened.');
      } else if (a === 'delete_job') {
        const job = DB.getJobById(p.jobId);
        if (!job) {
          // The row is not on the server (a corrupt local "ghost"). Purge it.
          const n = DB.purgeGhostJobs ? DB.purgeGhostJobs() : 0;
          try { if (_state.currentView === 'jobs') renderJobList(); else renderDashboard(); } catch(e){}
          _pointyAppend('bot', n > 0
            ? '&#9989; Removed ' + n + ' broken job entr' + (n === 1 ? 'y' : 'ies') + '.'
            : 'That job is already gone.');
          return;
        }
        const nm = job.customerName;
        await DB.deleteJob(p.jobId);
        _pointyAppend('bot', '&#9989; Deleted <b>' + _esc(nm) + '</b>.');
      } else if (a === 'add_note') {
        const job = DB.getJobById(p.jobId); if (!job) throw new Error('Job not found');
        job.notes = ((job.notes||'') + (job.notes ? ' | ' : '') + p.note).trim();
        await DB.saveJob(job);
        _pointyAppend('bot', '&#9989; Note added to <b>' + _esc(job.customerName) + '</b>.');
      } else if (a === 'add_tech') {
        const st = DB.getSettings();
        const techs = [...(st.technicians||[])];
        techs.push({ id: DB.generateId(), name: p.name, phone:'', color:'#3B82F6',
          percent: Number(p.percent)||0, zelle:'', zipCodes:[], isOwner:false, isUserAccount:false });
        DB.updateSettingsCache({ ...st, technicians: techs });
        const sess = await SupabaseClient.auth.getSession();
        const r = await fetch('/api/save-technicians', { method:'POST',
          headers:{'Content-Type':'application/json','Authorization':'Bearer '+sess.data.session.access_token},
          body: JSON.stringify({ technicians: techs.filter(t=>!t.isUserAccount) }) });
        if (!r.ok) throw new Error('Save failed');
        _pointyAppend('bot', '&#9989; Added technician <b>' + _esc(p.name) + '</b>.');
      } else if (a === 'add_company') {
        const st = DB.getSettings();
        const ls = [...(st.leadSources||[])];
        ls.push({ id: DB.generateId(), name: p.name, contractorPercent: Number(p.contractorPercent)||0 });
        await DB.saveSettings({ ...st, leadSources: ls });
        _pointyAppend('bot', '&#9989; Added company <b>' + _esc(p.name) + '</b>.');
      } else if (a === 'mark_estimate') {
        const job = DB.getJobById(p.jobId); if (!job) throw new Error('Job not found');
        job.status = 'follow_up'; await DB.saveJob(job);
        _pointyAppend('bot', '&#9989; <b>' + _esc(job.customerName) + '</b> moved to Estimates.');
      } else if (a === 'update_job') {
        const job = DB.getJobById(p.jobId); if (!job) throw new Error('Job not found');
        if (p.scheduledDate) job.scheduledDate = p.scheduledDate;
        if (p.scheduledTime) job.scheduledTime = _normTimeWindow(p.scheduledTime);
        if (p.address) job.address = p.address;
        if (p.city) job.city = p.city;
        if (p.state) job.state = p.state;
        if (p.zip) job.zip = p.zip;
        if (p.phone) job.phone = LeadParser.formatPhone(p.phone);
        if (p.description) job.description = p.description;
        if (p.notes) job.notes = p.notes;
        if (p.jobType) job.jobType = p.jobType;
        if (p.leadChannel) job.leadChannel = p.leadChannel;
        if (job.scheduledDate && job.status === 'new') job.status = 'scheduled';
        await DB.saveJob(job);
        try { SyncManager.queueJob(job.jobId); } catch(e){}
        _pointyAppend('bot', '&#9989; Updated <b>' + _esc(job.customerName) + '</b>.');
      } else if (a === 'sync_sheets') {
        _pointyAppend('bot', 'Syncing to Google Sheets&hellip;');
        try { await App.syncAll(); _pointyAppend('bot', '&#9989; Synced.'); }
        catch(e) { _pointyAppend('bot', 'Sync failed: ' + _esc(e.message||'error')); }
      } else if (a === 'bulk_action') {
        const ids = pend.bulkJobs || []; let n = 0;
        for (const jid of ids) {
          const job = DB.getJobById(jid); if (!job) continue;
          if (p.op === 'mark_lost') { job.status = 'lost'; job.lostReason = Pipeline.reasonFromText(p.reason) || 'other'; job.lostNote = p.reason || 'Bulk via Pointy'; job.lostAt = new Date().toISOString(); await DB.saveJob(job); n++; }
          else if (p.op === 'mark_estimate') { job.status = 'follow_up'; await DB.saveJob(job); n++; }
        }
        _pointyAppend('bot', `&#9989; Updated <b>${n}</b> job(s).`);
      }
      if (_state.currentView === 'dashboard') renderDashboard();
    } catch (e) {
      _pointyAppend('bot', _esc('Could not do that: ' + (e.message||'error')));
    }
  }

  return {
    init,

    // Auth
    logout,
    toggleUserMenu,
    closeUserMenu,
    toggleMoreMenu,
    hideMoreMenu,

    navigate,
    goBack,
    showEstimateModal,
    saveEstimate,
    onReconnect,

    // Dashboard
    renderDashboard,

    // Job List
    renderJobList,
    setJobFilter,
    filterJobs,

    // New Job
    parseLead,
    bulkAddLeads,
    showCustomerHistory,
    startBlankJob,
    goToStep,
    checkReturningCustomer,
    onZipChange,
    onSourceChange,
    selectPayMethod,
    updatePayoutPreview,
    saveNewJob,
    openCalendarPicker,
    calendarPickDay,
    calendarPickerShiftMonth,
    pointySend,
    pointyDo,
    pointyCancel,
    _selectTech,

    // Job Detail
    openJobDetail,
    setJobStatus,
    reopenJob,
    showCloseJobModal,
    showEditJobModal,
    finalizeJob,
    markJobLost,
    openLostSheet,
    setJobType,
    setLeadChannel,
    onDescInput,
    _selectJobType,
    _updateClosePreview,
    _closeSelectPay,
    _closeTaxSelect,
    _editAutoFillPayout,
    _editSyncTimeWindow,
    _newSyncTimeWindow,
    _reportsSetSource,
    showReportJobs,
    toggleTheme,
    _editSelectPay,
    _editTaxSelect,
    _saveEditedJob,
    confirmDeleteJob,

    // Zelle
    showZelleMemo,
    _copyZelleMemo,
    openZelleRequest,
    _checkZelleFallback,

    // Photos
    handlePhotoUpload,
    viewPhoto,
    deletePhoto,

    // Calendar
    renderCalendar,
    calendarShift,
    calendarToday,
    calendarFilterByTech,
    dispatchTechSchedule,

    // PDF
    navigateToJob,
    toggleDetailSection,
    exportJobPDF,


    // Admin invite
    showDispatcherPermissions,
    saveDispatcherPermissions,
    showInviteModal,
    closeInviteModal,
    toggleContractorFields,
    submitInvite,
    _changeUserRole,
    _confirmRemoveUser,
    _sendInviteWA,
    _sendInviteWAFromInput,
    _sendCredentialsWA,
    _sendLoginCodeWA,
    _sendUserWALink,
    _renderAdminUsersSection,

    // WhatsApp
    openWhatsApp,
    openClosingSheet,
    openDispatchModal,
    _doDispatch,
    copyJobDetails,

    // Settings
    saveSettings,
    testNotification,
    testNotificationSound,
    requestPushPermission,
    showTechModal,
    toggleSettingsList,
    saveTech,
    deleteTech,
    showSourceModal,
    saveSource,
    deleteSource,

    // Sync
    syncAll,
    testSync,

    // Data
    exportData,
    clearAllData,
    forceClearCache,

    // Kanban / view toggle
    toggleJobsView,
    renderKanban,

    // Follow-up / customer messages / estimate funnel
    sendFollowUpWhatsApp,
    openMessageSheet,
    skipReview,
    winEstimate,

    // Modals
    showModal,
    closeModal,

    // Toast
    showToast,

    // PWA
    pwaInstall: () => window._pwaInstall && window._pwaInstall(),
    pwaDismiss: () => window._pwaDismiss && window._pwaDismiss(),

    // First-admin setup
    setFirstSetupInProgress,
    completeFirstSetup,
  };

})();

// ══════════════════════════════════════════════════════════
// BOOT
// ══════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', () => {
  App.init();
});

// Last-resort safety net — only fires if app-shell is STILL visible after 6s
// (meaning auth init genuinely hung). Never fires when the app loaded correctly.
window.addEventListener('load', () => {
  setTimeout(() => {
    const shell = document.getElementById('app-shell');
    // Only act if the shell is still in the DOM and visible
    if (!shell || shell.style.display === 'none') return;
    const login = document.getElementById('login-screen');
    const app   = document.getElementById('app');
    const appVisible = app && !app.classList.contains('hidden');
    const loginVisible = login && !login.classList.contains('hidden');
    if (!appVisible && !loginVisible) {
      shell.style.display = 'none';
      if (login) login.classList.remove('hidden');
    }
  }, 6000);
});

// ============================================================
// IDENTITY DEBUG UI
// ============================================================

async function refreshIdentityDebug() {
  const output = document.getElementById('identity-debug-output');
  if (!output) return;

  try {
    // Get all identity sources
    const currentUser = Auth.getUser();
    const { data: { session } } = await SupabaseClient.auth.getSession();
    const { data: { user: authUser } } = await SupabaseClient.auth.getUser();

    let profileData = null;
    if (session?.user?.id) {
      const { data } = await SupabaseClient
        .from('profiles')
        .select('*')
        .eq('id', session.user.id)
        .single();
      profileData = data;
    }

    // Check for mismatches
    const sessionId = session?.user?.id;
    const authId = authUser?.id;
    const currentId = currentUser?.id;
    const profileId = profileData?.id;

    const allMatch =
      sessionId === authId &&
      authId === currentId &&
      currentId === profileId;

    const html = `
<div style="line-height: 1.6;">
  <div style="margin-bottom: 10px; font-weight: bold; color: ${allMatch ? '#0f0' : '#f00'};">
    ${allMatch ? '✅ ALL IDs MATCH' : '❌ IDENTITY MISMATCH DETECTED'}
  </div>

  <div style="margin-bottom: 15px;">
    <div style="color: #0ff; margin-bottom: 5px;">📱 Session (localStorage):</div>
    <div>  user_id: ${sessionId || 'null'}</div>
    <div>  email: ${session?.user?.email || 'null'}</div>
    <div>  created: ${session?.user?.created_at || 'null'}</div>
  </div>

  <div style="margin-bottom: 15px;">
    <div style="color: #0ff; margin-bottom: 5px;">🔐 Auth.getUser() (Supabase):</div>
    <div>  user_id: ${authId || 'null'}</div>
    <div>  email: ${authUser?.email || 'null'}</div>
    <div>  created: ${authUser?.created_at || 'null'}</div>
  </div>

  <div style="margin-bottom: 15px;">
    <div style="color: #0ff; margin-bottom: 5px;">👤 App currentUser:</div>
    <div>  user_id: ${currentId || 'null'}</div>
    <div>  name: ${currentUser?.name || 'null'}</div>
    <div>  role: ${currentUser?.role || 'null'}</div>
    <div>  email: ${currentUser?.email || 'null'}</div>
  </div>

  <div style="margin-bottom: 15px;">
    <div style="color: #0ff; margin-bottom: 5px;">📋 Database Profile:</div>
    <div>  profile_id: ${profileId || 'null'}</div>
    <div>  name: ${profileData?.name || 'null'}</div>
    <div>  role: ${profileData?.role || 'null'}</div>
    <div>  created: ${profileData?.created_at || 'null'}</div>
  </div>

  <div style="margin-top: 15px; padding: 10px; background: ${allMatch ? '#064e3b' : '#450a0a'}; border-radius: 4px;">
    ${allMatch
      ? '✅ Identity is consistent across all sources'
      : '❌ WARNING: Stale session detected. Use "Clear All & Force Logout" button.'}
  </div>
</div>
`;

    output.innerHTML = html;
  } catch (error) {
    output.innerHTML = `<div style="color: #f00;">Error loading identity data: ${error.message}</div>`;
  }
}

async function clearAllSessions() {
  if (!confirm('This will clear all cached data and force logout. Continue?')) {
    return;
  }

  try {
    // Clear Supabase session
    await SupabaseClient.auth.signOut();

    // Clear all localStorage
    localStorage.clear();

    // Clear all sessionStorage
    sessionStorage.clear();

    // Force reload
    window.location.reload();
  } catch (error) {
    alert('Error clearing sessions: ' + error.message);
  }
}

// Make functions globally available
window.refreshIdentityDebug = refreshIdentityDebug;
window.clearAllSessions = clearAllSessions;

// ============================================================
// PUSH EVENT LOGS (DURABLE)
// ============================================================

async function refreshPushLogs() {
  const output = document.getElementById('push-logs-output');
  if (!output) return;

  try {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('OnPointCRM_PushLogs', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('push_events')) {
          const store = db.createObjectStore('push_events', { keyPath: 'id', autoIncrement: true });
          store.createIndex('timestamp', 'timestamp', { unique: false });
        }
      };
    });

    const tx = db.transaction(['push_events'], 'readonly');
    const store = tx.objectStore('push_events');
    const logs = await new Promise((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    db.close();

    if (logs.length === 0) {
      output.innerHTML = '<div style="color: #888;">No push events logged yet. Background push events will appear here.</div>';
      return;
    }

    // Sort by timestamp descending (newest first)
    logs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    const html = logs.slice(0, 50).map((log, index) => {
      const color = log.event === 'PUSH_ERROR' ? '#f00' :
                    log.event === 'NOTIFICATION_SHOWN' ? '#0f0' :
                    '#0ff';

      return `
<div style="margin-bottom: 15px; padding: 10px; background: rgba(255,255,255,0.05); border-left: 3px solid ${color};">
  <div style="color: ${color}; font-weight: bold;">${index + 1}. ${log.event}</div>
  <div>Timestamp: ${log.timestamp}</div>
  ${log.data ? `<div>Title: ${log.data.title || 'N/A'}</div>` : ''}
  ${log.data ? `<div>Body: ${log.data.body || 'N/A'}</div>` : ''}
  ${log.data ? `<div>Job ID: ${log.data.jobId || 'N/A'}</div>` : ''}
  ${log.title ? `<div>Title: ${log.title}</div>` : ''}
  ${log.body ? `<div>Body: ${log.body}</div>` : ''}
  ${log.jobId ? `<div>Job ID: ${log.jobId}</div>` : ''}
  ${log.parseError ? `<div style="color: #ff0;">Parse Error: ${log.parseError}</div>` : ''}
  ${log.error ? `<div style="color: #f00;">Error: ${log.error.message}</div>` : ''}
  ${log.error && log.error.stack ? `<div style="color: #f00; font-size: 10px; overflow-x: auto;">Stack: ${log.error.stack}</div>` : ''}
</div>
      `.trim();
    }).join('');

    output.innerHTML = `
<div style="margin-bottom: 10px; color: #0f0;">
  Total Events: ${logs.length} (showing last 50)
</div>
${html}
    `;

  } catch (error) {
    output.innerHTML = `<div style="color: #f00;">Error loading push logs: ${error.message}</div>`;
  }
}

async function clearPushLogs() {
  if (!confirm('Clear all push event logs?')) return;

  try {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('OnPointCRM_PushLogs', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });

    const tx = db.transaction(['push_events'], 'readwrite');
    const store = tx.objectStore('push_events');
    store.clear();

    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    db.close();

    alert('Push logs cleared');
    refreshPushLogs();
  } catch (error) {
    alert('Error clearing logs: ' + error.message);
  }
}

window.refreshPushLogs = refreshPushLogs;
window.clearPushLogs = clearPushLogs;

// Auto-refresh identity debug and push logs when settings view is shown
const settingsObserver = new MutationObserver(() => {
  const settingsView = document.getElementById('view-settings');
  if (settingsView && !settingsView.classList.contains('hidden')) {
    refreshIdentityDebug();
    refreshPushLogs();
  }
});

// Observe body for class changes on views
if (document.body) {
  settingsObserver.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ['class']
  });
}
