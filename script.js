/* ============================================================
   LMS Pro — script.js (FIXED VERSION)
   All application logic: auth, classes, classwork, notifications.

   FIXES APPLIED:
   ─ Student dashboard now properly refreshes after joining class
   ─ Real-time listeners properly attached and cleaned up
   ─ Notification system properly refreshes when classes change
   ─ Better error handling throughout
   ─ Fixed race conditions in class loading
   ============================================================ */

/* ── Firebase initialisation ── */
const firebaseConfig = {
  apiKey:            "AIzaSyABmf9mRVSBibj1Dw3Ff02V3AwT9iU9Rzg",
  authDomain:        "lms-system-c6aaa.firebaseapp.com",
  projectId:         "lms-system-c6aaa",
  storageBucket:     "lms-system-c6aaa.appspot.com"
};
firebase.initializeApp(firebaseConfig);
const db      = firebase.firestore();
const auth    = firebase.auth();
const storage = firebase.storage();

/* ── Global state ── */
let currentUser  = null;
let userRole     = null;
let userName     = null;

let currentClassId   = null;
let currentWorkType  = 'assignment';
let currentEditWorkType = 'assignment';
let currentAssignId  = null;
let currentAssignPoints = 100;

let questions    = [];
let selectedFile = null;
let sidebarOpen  = true;
let allAdminUsers = [];

/* ── Notification state ── */
let notifData = { all: [], deadlines: [], announcements: [], grades: [] };
let notifUnread      = 0;
let currentNotifTab  = 'all';
let notifPanelOpen   = false;
let readNotifIds = new Set(JSON.parse(localStorage.getItem('lms_read_notifs') || '[]'));
let notifListeners   = [];

/* ── Class listeners ── */
let classesListener = null; // Single listener for classes collection

/* ── Class colour palette ── */
const CLASS_COLORS = [
  { bg: 'linear-gradient(135deg,#5b73e8,#3d55c8)', accent: '#5b73e8' },
  { bg: 'linear-gradient(135deg,#43b07a,#2d8a5e)', accent: '#43b07a' },
  { bg: 'linear-gradient(135deg,#e05c5c,#b83a3a)', accent: '#e05c5c' },
  { bg: 'linear-gradient(135deg,#8b5cf6,#6d3fc2)', accent: '#8b5cf6' },
  { bg: 'linear-gradient(135deg,#e8a23a,#c07820)', accent: '#e8a23a' },
  { bg: 'linear-gradient(135deg,#2cb8a8,#1a8a7e)', accent: '#2cb8a8' },
  { bg: 'linear-gradient(135deg,#d96b8c,#b04468)', accent: '#d96b8c' },
  { bg: 'linear-gradient(135deg,#6b8cda,#3d5fb8)', accent: '#6b8cda' },
];

function getClassColor(id) {
  let hash = 0;
  for (const c of (id || '')) hash += c.charCodeAt(0);
  return CLASS_COLORS[hash % CLASS_COLORS.length];
}


/* ============================================================
   AUTH
   ============================================================ */

function showPage(id) {
  ['loginPage', 'registerPage'].forEach(p =>
    document.getElementById(p).classList.add('hidden'));
  document.getElementById(id).classList.remove('hidden');
}

async function loginUser() {
  const email = document.getElementById('loginEmail').value.trim();
  const pass  = document.getElementById('loginPass').value;
  if (!email || !pass) return showNotif('loginNotif', 'Please fill in all fields', 'error');
  try {
    const u  = await auth.signInWithEmailAndPassword(email, pass);
    currentUser = u.user;
    const d  = await db.collection('users').doc(currentUser.uid).get();
    if (!d.exists) {
      await auth.signOut();
      return showNotif('loginNotif', 'User profile not found', 'error');
    }
    userRole = d.data().role;
    userName = d.data().name || email.split('@')[0];
    startApp();
  } catch (e) {
    showNotif('loginNotif', 'Login failed: ' + e.message, 'error');
  }
}

async function registerUser() {
  const name  = document.getElementById('regName').value.trim();
  const email = document.getElementById('regEmail').value.trim();
  const pass  = document.getElementById('regPass').value;
  const role  = document.getElementById('regRole').value;
  if (!name || !email || !pass) return showNotif('regNotif', 'Please fill in all fields', 'error');
  if (pass.length < 6) return showNotif('regNotif', 'Password must be at least 6 characters', 'error');
  try {
    const u  = await auth.createUserWithEmailAndPassword(email, pass);
    currentUser = u.user;
    await db.collection('users').doc(currentUser.uid).set({ 
      email, 
      role, 
      name,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    userRole = role;
    userName = name;
    startApp();
  } catch (e) {
    showNotif('regNotif', 'Registration failed: ' + e.message, 'error');
  }
}

function logout() { 
  // Clean up listeners
  if (classesListener) classesListener();
  notifListeners.forEach(unsub => unsub());
  auth.signOut(); 
  location.reload(); 
}


/* ============================================================
   APP BOOTSTRAP
   ============================================================ */

function startApp() {
  document.getElementById('authSection').classList.add('hidden');
  document.getElementById('mainApp').classList.remove('hidden');

  const initial = (userName || '?')[0].toUpperCase();
  document.getElementById('navAvatar').textContent      = initial;
  document.getElementById('streamAvatar').textContent   = initial;
  document.getElementById('navEmail').textContent       = userName;
  document.getElementById('menuRoleLabel').textContent  = userRole.toUpperCase();

  // Populate sidebar user card
  document.getElementById('sidebarAvatar').textContent    = initial;
  document.getElementById('sidebarUserName').textContent  = userName || 'User';
  document.getElementById('sidebarUserRole').textContent  = userRole.charAt(0).toUpperCase() + userRole.slice(1);

  // Role pill in nav
  const pill = document.getElementById('navRolePill');
  if (pill && userRole !== 'admin') {
    pill.textContent = userRole.charAt(0).toUpperCase() + userRole.slice(1);
    pill.classList.remove('hidden');
    pill.style.background = userRole === 'teacher' ? 'var(--amber-light)' : 'var(--primary-light)';
    pill.style.color = userRole === 'teacher' ? 'var(--amber)' : 'var(--primary)';
    pill.style.borderColor = userRole === 'teacher' ? 'var(--amber)' : 'var(--primary-mid)';
  }

  if (userRole === 'admin') {
    document.getElementById('sidebar').classList.add('hidden');
    document.getElementById('adminSidebar').classList.remove('hidden');
    document.getElementById('notifBellBtn').classList.add('hidden');
    const el = document.getElementById('adminSidebarName');
    if (el) el.textContent = userName || 'Admin';
    const av = document.getElementById('adminSidebarAvatar');
    if (av) av.textContent = initial;
    navigate('admin');
    loadAdminDashboard();
  } else {
    if (userRole === 'teacher') {
      document.getElementById('createClassBtn').classList.remove('hidden');
      document.getElementById('homeSubtitle').textContent = 'Classes you teach';
    } else {
      document.getElementById('joinClassBtn').classList.remove('hidden');
      document.getElementById('homeSubtitle').textContent = 'Your enrolled courses';
    }
    loadClasses();
    navigate('home');
    setupNotificationListeners();
  }
}


/* ============================================================
   NAVIGATION
   ============================================================ */

function navigate(view) {
  ['home', 'todo', 'class', 'assignDetail', 'admin'].forEach(v => {
    const el = document.getElementById(v + 'View');
    if (el) el.classList.add('hidden');
  });
  ['sideHome', 'sideTodo'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.remove('active');
  });

  if (view === 'home') {
    document.getElementById('homeView').classList.remove('hidden');
    document.getElementById('sideHome')?.classList.add('active');
  } else if (view === 'todo') {
    document.getElementById('todoView').classList.remove('hidden');
    document.getElementById('sideTodo')?.classList.add('active');
    loadTodo();
  } else if (view === 'class') {
    document.getElementById('classView').classList.remove('hidden');
  } else if (view === 'admin') {
    document.getElementById('adminView').classList.remove('hidden');
  }
}

function toggleSidebar() {
  sidebarOpen = !sidebarOpen;
  document.getElementById('sidebar').classList.toggle('collapsed', !sidebarOpen);
}

function toggleUserMenu() {
  document.getElementById('userMenu').classList.toggle('hidden');
}

document.addEventListener('click', e => {
  const menu = document.getElementById('userMenu');
  if (menu && !menu.closest('.dropdown').contains(e.target))
    menu.classList.add('hidden');

  const createMenu = document.getElementById('createMenu');
  if (createMenu && !createMenu.closest('.dropdown')?.contains(e.target))
    createMenu.classList.add('hidden');

  const panel = document.getElementById('notifPanel');
  const bell  = document.getElementById('notifBellBtn');
  if (panel && !panel.contains(e.target) && !bell?.contains(e.target))
    closeNotifPanel();
});


/* ============================================================
   TOAST / INLINE NOTIFICATIONS
   ============================================================ */

function showNotif(containerId, msg, type = 'success') {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = `<div class="notif notif-${type}">${msg}</div>`;
  setTimeout(() => { el.innerHTML = ''; }, 5000);
}

function showGlobalNotif(msg, type = 'success') {
  showNotif('globalNotif', msg, type);
}


/* ============================================================
   🔔 NOTIFICATION BELL SYSTEM (FIXED)
   ============================================================ */

async function setupNotificationListeners() {
  notifListeners.forEach(unsub => unsub());
  notifListeners = [];
  notifData = { all: [], deadlines: [], announcements: [], grades: [] };

  try {
    const classSnap = await db.collection('classes').get();

    for (const classDoc of classSnap.docs) {
      const c = classDoc.data();

      if (userRole === 'student' && !c.students.includes(currentUser.email)) continue;
      if (userRole === 'teacher' && c.teacherId !== currentUser.uid) continue;

      attachAssignmentListener(classDoc.id, c);
      attachAnnouncementListener(classDoc.id, c);
    }
  } catch (error) {
    console.error('Error setting up notification listeners:', error);
  }
}

function attachAssignmentListener(classId, classData) {
  const unsub = db.collection('classes').doc(classId)
    .collection('assignments')
    .onSnapshot(async () => {
      await rebuildAssignmentNotifs(classId, classData);
      rebuildAllArray();
      updateBadge();
      if (notifPanelOpen) renderNotifPanel();
    }, error => {
      console.error('Assignment listener error:', error);
    });
  notifListeners.push(unsub);
}

function attachAnnouncementListener(classId, classData) {
  const unsub = db.collection('classes').doc(classId)
    .collection('announcements')
    .onSnapshot(async () => {
      await rebuildAnnouncementNotifs(classId, classData);
      rebuildAllArray();
      updateBadge();
      if (notifPanelOpen) renderNotifPanel();
    }, error => {
      console.error('Announcement listener error:', error);
    });
  notifListeners.push(unsub);
}

async function rebuildAssignmentNotifs(classId, classData) {
  notifData.deadlines = notifData.deadlines.filter(n => n.classId !== classId);
  notifData.grades    = notifData.grades.filter(n    => n.classId !== classId);

  try {
    const assignSnap = await db.collection('classes').doc(classId).collection('assignments').get();
    const now        = new Date();
    const color      = getClassColor(classId);

    for (const aDoc of assignSnap.docs) {
      const a = aDoc.data();

      if (userRole === 'student') {
        const subSnap = await db.collection('classes').doc(classId)
          .collection('assignments').doc(aDoc.id)
          .collection('subs')
          .where('student', '==', currentUser.email).get();

        if (!subSnap.empty) {
          const sub = subSnap.docs[0].data();
          if (sub.grade !== null && sub.grade !== undefined) {
            const nid    = `grade-${aDoc.id}`;
            const item   = {
              id: nid, type: 'grade',
              icon: '📊', iconBg: '#5b73e8',
              title: `"${a.title}" has been graded`,
              sub:   `${classData.name} · ${sub.grade}/${a.points} pts (${Math.round(sub.grade / a.points * 100)}%)`,
              time:  'Recently',
              classId, assignId: aDoc.id,
              subId: subSnap.docs[0].id,
              unread: !readNotifIds.has(nid),
              classColor: color.accent
            };
            notifData.grades.push(item);
          }
          continue;
        }

        const due      = a.due ? new Date(a.due) : null;
        const daysLeft = due ? Math.ceil((due - now) / (1000 * 60 * 60 * 24)) : null;
        if (due && daysLeft > 7) continue;

        const nid      = `deadline-${aDoc.id}`;
        const typeIcon = a.type === 'quiz' ? '❓' : a.type === 'exam' ? '📋' : '📄';
        const iconBg   = a.type === 'quiz' ? '#43b07a' : a.type === 'exam' ? '#e05c5c' : '#5b73e8';
        let urgency    = '';
        if (!due)            urgency = 'No due date';
        else if (daysLeft < 0)   urgency = 'Past due';
        else if (daysLeft === 0) urgency = 'Due today';
        else if (daysLeft === 1) urgency = 'Due tomorrow';
        else                     urgency = `Due in ${daysLeft} days`;

        const item = {
          id: nid, type: 'deadline',
          icon: typeIcon, iconBg,
          title:    a.title,
          sub:      `${classData.name} · ${(a.type || 'assignment').charAt(0).toUpperCase() + (a.type || 'assignment').slice(1)} · ${a.points} pts`,
          urgency,  daysLeft, due,
          time:     due ? due.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—',
          classId,  assignId: aDoc.id,
          points:   a.points, workType: a.type || 'assignment',
          unread:   !readNotifIds.has(nid),
          classColor: color.accent
        };
        notifData.deadlines.push(item);

      } else if (userRole === 'teacher') {
        const subsSnap   = await db.collection('classes').doc(classId)
          .collection('assignments').doc(aDoc.id).collection('subs').get();
        const ungraded   = subsSnap.docs.filter(d =>
          d.data().grade === null || d.data().grade === undefined);

        if (ungraded.length > 0) {
          const nid  = `ungraded-${aDoc.id}`;
          const item = {
            id: nid, type: 'deadline',
            icon: '📝', iconBg: '#e8a23a',
            title: `${ungraded.length} submission${ungraded.length > 1 ? 's' : ''} to grade`,
            sub:   `${a.title} · ${classData.name}`,
            time:  'Pending',
            urgency: `${ungraded.length} ungraded`,
            classId, assignId: aDoc.id,
            unread: !readNotifIds.has(nid),
            classColor: color.accent,
            isTeacherGrade: true
          };
          notifData.deadlines.push(item);
        }
      }
    }

    notifData.deadlines.sort((a, b) => {
      if (!a.due) return 1;
      if (!b.due) return -1;
      return new Date(a.due) - new Date(b.due);
    });
  } catch (error) {
    console.error('Error rebuilding assignment notifications:', error);
  }
}

async function rebuildAnnouncementNotifs(classId, classData) {
  notifData.announcements = notifData.announcements.filter(n => n.classId !== classId);

  try {
    const annSnap = await db.collection('classes').doc(classId)
      .collection('announcements')
      .orderBy('createdAt', 'desc')
      .limit(3)
      .get();

    const color = getClassColor(classId);

    annSnap.forEach(annDoc => {
      const ann  = annDoc.data();
      const nid  = `ann-${annDoc.id}`;
      const date = ann.createdAt
        ? new Date(ann.createdAt.toDate()).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : 'Recently';

      const item = {
        id: nid, type: 'announcement',
        icon: '📢', iconBg: '#8b5cf6',
        title: classData.name,
        sub:   ann.text.length > 60 ? ann.text.substring(0, 60) + '…' : ann.text,
        time:  date,
        classId,
        unread: !readNotifIds.has(nid),
        classColor: color.accent
      };
      notifData.announcements.push(item);
    });
  } catch (error) {
    console.error('Error rebuilding announcement notifications:', error);
  }
}

function rebuildAllArray() {
  notifData.all = [
    ...notifData.deadlines,
    ...notifData.announcements,
    ...notifData.grades
  ];
  notifUnread = notifData.all.filter(n => n.unread).length;
}

function updateBadge() {
  const badge = document.getElementById('notifBadge');
  if (notifUnread > 0) {
    badge.textContent = notifUnread > 99 ? '99+' : notifUnread;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function toggleNotifPanel() {
  notifPanelOpen = !notifPanelOpen;
  const panel = document.getElementById('notifPanel');
  if (notifPanelOpen) {
    panel.classList.remove('hidden');
    renderNotifPanel();
  } else {
    panel.classList.add('hidden');
  }
}

function closeNotifPanel() {
  notifPanelOpen = false;
  document.getElementById('notifPanel').classList.add('hidden');
}

function switchNotifTab(tab) {
  currentNotifTab = tab;
  document.querySelectorAll('.notif-tab-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(`ntab-${tab}`)?.classList.add('active');
  renderNotifPanel();
}

function renderNotifPanel() {
  const body  = document.getElementById('notifPanelBody');
  const items = notifData[currentNotifTab] || [];

  if (items.length === 0) {
    body.innerHTML = `
      <div class="notif-empty">
        <svg width="44" height="44" fill="none" stroke="var(--gray-300)" stroke-width="1.5" viewBox="0 0 24 24">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
          <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
        </svg>
        <p style="font-weight:700;color:var(--gray-700);margin-bottom:4px">All caught up!</p>
        <p style="font-size:12px">No notifications here</p>
      </div>`;
    return;
  }

  body.innerHTML = items.map(item => {
    let chipBg, chipColor;
    if (item.daysLeft === undefined || item.daysLeft === null) {
      chipBg = 'transparent'; chipColor = 'transparent';
    } else if (item.daysLeft < 0) {
      chipBg = '#2a2624'; chipColor = '#fff';
    } else if (item.daysLeft === 0) {
      chipBg = 'var(--coral-light)';    chipColor = 'var(--coral)';
    } else if (item.daysLeft === 1) {
      chipBg = 'var(--amber-light)'; chipColor = 'var(--amber)';
    } else {
      chipBg = 'var(--sage-light)';  chipColor = 'var(--sage)';
    }

    const urgencyHtml = item.urgency ? `
      <span style="font-size:10px;font-weight:800;padding:2px 7px;border-radius:50px;
                   background:${chipBg};color:${chipColor};margin-left:5px">
        ${item.urgency}
      </span>` : '';

    const actionHtml = !item.isTeacherGrade && item.type === 'deadline' ? `
      <div style="margin-top:6px">
        <button class="notif-submit-btn"
          onclick="event.stopPropagation();
                   closeNotifPanel();
                   openClassAndSubmit('${item.classId}','${item.assignId}',
                     '${(item.title || '').replace(/'/g, "\\'")}',
                     ${item.points || 100},'${item.workType || 'assignment'}')">
          Submit Now
        </button>
      </div>` :
      item.isTeacherGrade ? `
      <div style="margin-top:6px">
        <button class="notif-submit-btn" style="background:var(--primary)"
          onclick="event.stopPropagation();
                   closeNotifPanel();
                   openClassAndGrade('${item.classId}','${item.assignId}')">
          Grade Now
        </button>
      </div>` : '';

    return `
      <div class="notif-item ${item.unread ? 'unread' : ''}"
           onclick="handleNotifClick('${item.id}','${item.classId}','${item.type}',
                                      '${item.assignId || ''}','${item.subId || ''}')">
        <div class="notif-item-icon" style="background:${item.iconBg}18">
          <span style="font-size:17px">${item.icon}</span>
        </div>
        <div class="notif-item-body">
          <div class="notif-item-title">${item.title}${urgencyHtml}</div>
          <div class="notif-item-sub">${item.sub}</div>
          <div class="notif-item-time">${item.time}</div>
          ${actionHtml}
        </div>
        <div style="width:3px;background:${item.classColor};opacity:.6;align-self:stretch;flex-shrink:0;border-radius:0 var(--r-md) var(--r-md) 0"></div>
      </div>`;
  }).join('');
}

function markAllRead() {
  notifData.all.forEach(n => { readNotifIds.add(n.id); n.unread = false; });
  ['deadlines', 'announcements', 'grades'].forEach(k =>
    notifData[k].forEach(n => n.unread = false));
  localStorage.setItem('lms_read_notifs', JSON.stringify([...readNotifIds]));
  notifUnread = 0;
  updateBadge();
  renderNotifPanel();
}

function handleNotifClick(nid, classId, type, assignId, subId) {
  readNotifIds.add(nid);
  const item = notifData.all.find(n => n.id === nid);
  if (item) item.unread = false;
  notifUnread = Math.max(0, notifUnread - 1);
  updateBadge();
  localStorage.setItem('lms_read_notifs', JSON.stringify([...readNotifIds]));
  closeNotifPanel();

  if (type === 'grade' && assignId && subId) {
    openClassAndViewSub(classId, assignId, subId);
  } else if (classId) {
    openClass(classId).then(() => {
      if (type === 'deadline') switchClassTab('classwork');
      else switchClassTab('stream');
    });
  }
}

async function openClassAndSubmit(classId, assignId, title, points, type) {
  currentClassId = classId;
  openSubmit(assignId, title, points, type);
}
async function openClassAndGrade(classId, assignId) {
  await openClass(classId);
  switchClassTab('classwork');
}
async function openClassAndViewSub(classId, assignId, subId) {
  currentClassId = classId;
  await openClass(classId);
  viewMySubmission(assignId, subId);
}


/* ============================================================
   CONFIRM DELETE HELPER
   ============================================================ */

function confirmDelete(title, msg, onConfirm) {
  document.getElementById('confirmDeleteTitle').textContent = title;
  document.getElementById('confirmDeleteMsg').textContent   = msg;
  const btn = document.getElementById('confirmDeleteBtn');
  btn.onclick = () => { closeModal('modalConfirmDelete'); onConfirm(); };
  openModal('modalConfirmDelete');
}


/* ============================================================
   CLASSES (FIXED - Main Issue Here)
   ============================================================ */

function openCreateClassModal() { openModal('modalCreateClass'); }
function openJoinClassModal()   { openModal('modalJoinClass'); }

async function createClass() {
  const name = document.getElementById('ccName').value.trim();
  if (!name) return alert('Class name is required');
  const code = Math.random().toString(36).substring(2, 8).toUpperCase();
  
  try {
    await db.collection('classes').add({
      name,
      section:     document.getElementById('ccSection').value.trim(),
      subject:     document.getElementById('ccSubject').value.trim(),
      room:        document.getElementById('ccRoom').value.trim(),
      teacher:     currentUser.email,
      teacherName: userName,
      teacherId:   currentUser.uid,
      code, 
      students: [],
      createdAt:   firebase.firestore.FieldValue.serverTimestamp()
    });
    
    closeModal('modalCreateClass');
    // Clear form
    ['ccName', 'ccSection', 'ccSubject', 'ccRoom'].forEach(id => 
      document.getElementById(id).value = '');
    
    showGlobalNotif(`Class created! Code: <strong style="font-family:'Fira Code',monospace;font-size:16px">${code}</strong>`);
    
    // Refresh notification listeners to include new class
    await setupNotificationListeners();
  } catch (error) {
    console.error('Error creating class:', error);
    showGlobalNotif('Error creating class: ' + error.message, 'error');
  }
}

async function joinClass() {
  const code = document.getElementById('joinCode').value.trim().toUpperCase();
  if (!code) return showGlobalNotif('Please enter a class code', 'error');
  
  try {
    const snap = await db.collection('classes').where('code', '==', code).get();
    if (snap.empty) {
      return showGlobalNotif('Class not found. Check the code and try again.', 'error');
    }
    
    const doc  = snap.docs[0];
    const data = doc.data();
    
    if (data.students && data.students.includes(currentUser.email)) {
      closeModal('modalJoinClass');
      document.getElementById('joinCode').value = '';
      return showGlobalNotif('You are already in this class.', 'info');
    }
    
    // Add student to class
    await db.collection('classes').doc(doc.id).update({
      students: firebase.firestore.FieldValue.arrayUnion(currentUser.email)
    });
    
    closeModal('modalJoinClass');
    document.getElementById('joinCode').value = '';
    showGlobalNotif(`Joined ${data.name} successfully!`);
    
    // CRITICAL FIX: Refresh notification listeners to include new class
    await setupNotificationListeners();
    
    // The onSnapshot listener in loadClasses will automatically update the UI
  } catch (error) {
    console.error('Error joining class:', error);
    showGlobalNotif('Error joining class: ' + error.message, 'error');
  }
}

async function deleteClass(classId, className) {
  confirmDelete('Delete Class',
    `Delete "${className}"? All classwork and submissions will be permanently removed.`,
    async () => {
      try {
        const assignSnap = await db.collection('classes').doc(classId).collection('assignments').get();
        for (const aDoc of assignSnap.docs) {
          const subsSnap = await db.collection('classes').doc(classId)
            .collection('assignments').doc(aDoc.id).collection('subs').get();
          for (const s of subsSnap.docs) await s.ref.delete();
          await aDoc.ref.delete();
        }
        const annSnap = await db.collection('classes').doc(classId).collection('announcements').get();
        for (const a of annSnap.docs) await a.ref.delete();
        await db.collection('classes').doc(classId).delete();
        navigate('home');
        showGlobalNotif('Class deleted.', 'info');
        await setupNotificationListeners();
      } catch (error) {
        console.error('Error deleting class:', error);
        showGlobalNotif('Error deleting class: ' + error.message, 'error');
      }
    });
}

async function leaveClass(classId, className) {
  confirmDelete('Leave Class',
    `Leave "${className}"? You can rejoin using the class code.`,
    async () => {
      try {
        await db.collection('classes').doc(classId).update({
          students: firebase.firestore.FieldValue.arrayRemove(currentUser.email)
        });
        navigate('home');
        showGlobalNotif('Left the class.', 'info');
        await setupNotificationListeners();
      } catch (error) {
        console.error('Error leaving class:', error);
        showGlobalNotif('Error leaving class: ' + error.message, 'error');
      }
    });
}

/**
 * FIXED: Load all classes with real-time updates
 * This now properly updates when a student joins a class
 */
function loadClasses() {
  // Clean up existing listener
  if (classesListener) {
    classesListener();
  }
  
  // Set up real-time listener
  classesListener = db.collection('classes').onSnapshot(snap => {
    const grid        = document.getElementById('classGrid');
    const sideClasses = document.getElementById('sideClasses');
    
    if (!grid || !sideClasses) return;
    
    grid.innerHTML = ''; 
    sideClasses.innerHTML = '';
    let count = 0;

    snap.forEach(doc => {
      const c = doc.data();
      
      // Filter: only show relevant classes
      if (userRole === 'teacher' && c.teacherId !== currentUser.uid) return;
      if (userRole === 'student' && (!c.students || !c.students.includes(currentUser.email))) return;
      
      count++;

      const color    = getClassColor(doc.id);
      const isTeacher = userRole === 'teacher';

      const actionBtn = isTeacher
        ? `<button onclick="event.stopPropagation();deleteClass('${doc.id}','${(c.name || '').replace(/'/g, "\\'")}',this)"
                   class="btn-icon" style="color:var(--coral)">🗑 Delete</button>`
        : `<button onclick="event.stopPropagation();leaveClass('${doc.id}','${(c.name || '').replace(/'/g, "\\'")}',this)"
                   class="btn-icon" style="color:var(--coral)">↩ Leave</button>`;

      // Class card in the grid
      grid.innerHTML += `
        <div class="class-card" onclick="openClass('${doc.id}')">
          <div class="class-card-inner-shine"></div>
          <div class="class-card-header" style="background:${color.bg}">
            <div>
              <div class="class-card-title">${c.name || 'Untitled Class'}</div>
              <div class="class-card-teacher">${c.section || ''} ${c.subject ? '· ' + c.subject : ''}</div>
            </div>
            <div class="class-card-dots"></div>
          </div>
          <div class="class-card-body">
            ${c.subject ? `<div class="class-card-subject-chip">${c.subject}</div>` : ''}
            <div style="font-size:12px;color:var(--gray-500);margin-top:${c.subject ? '6px' : '0'}">
              Teacher: ${c.teacherName || c.teacher || 'Unknown'}
            </div>
            ${isTeacher ? `<div class="class-card-code" style="margin-top:8px">Code: ${c.code}</div>` : ''}
            ${c.room ? `<div style="font-size:11px;color:var(--gray-400);margin-top:4px">Room: ${c.room}</div>` : ''}
            <div style="margin-top:12px">${actionBtn}</div>
          </div>
        </div>`;

      // Sidebar entry
      sideClasses.innerHTML += `
        <div class="sidebar-item" onclick="openClass('${doc.id}')" id="side-${doc.id}">
          <div style="width:18px;height:18px;border-radius:4px;background:${color.accent};flex-shrink:0"></div>
          <span>${c.name || 'Untitled'}</span>
        </div>`;
    });

    document.getElementById('homeEmpty').classList.toggle('hidden', count > 0);
  }, error => {
    console.error('Error loading classes:', error);
    showGlobalNotif('Error loading classes: ' + error.message, 'error');
  });
}

async function openClass(id) {
  currentClassId = id;
  navigate('class');

  try {
    const doc = await db.collection('classes').doc(id).get();
    if (!doc.exists) {
      showGlobalNotif('Class not found', 'error');
      navigate('home');
      return;
    }
    
    const c   = doc.data();
    const color = getClassColor(id);
    const isTeacher = (userRole === 'teacher' && c.teacherId === currentUser.uid);

    document.querySelectorAll('.sidebar-item').forEach(el => el.classList.remove('active'));
    document.getElementById(`side-${id}`)?.classList.add('active');

    document.getElementById('classHeaderArea').innerHTML = `
      <div class="class-header" style="background:${color.bg};margin-bottom:0">
        <div class="class-header-dots"></div>
        <div style="display:flex;justify-content:space-between;align-items:flex-start;position:relative;z-index:1">
          <div style="font-size:12px;opacity:.7;cursor:pointer" onclick="navigate('home')">← Back to classes</div>
          ${isTeacher
            ? `<button onclick="deleteClass('${id}','${(c.name || '').replace(/'/g, "\\'")}')"
                       style="background:rgba(255,255,255,.2);border:1px solid rgba(255,255,255,.4);
                              color:#fff;border-radius:var(--r-sm);padding:4px 14px;cursor:pointer;font-size:12px">
                 🗑 Delete Class
               </button>`
            : `<button onclick="leaveClass('${id}','${(c.name || '').replace(/'/g, "\\'")}')"
                       style="background:rgba(255,255,255,.2);border:1px solid rgba(255,255,255,.4);
                              color:#fff;border-radius:var(--r-sm);padding:4px 14px;cursor:pointer;font-size:12px">
                 ↩ Leave Class
               </button>`}
        </div>
        <div class="class-header-title" style="position:relative;z-index:1">${c.name || 'Untitled Class'}</div>
        <div class="class-header-sub"   style="position:relative;z-index:1">
          ${c.section || ''} ${c.subject ? '· ' + c.subject : ''} ${c.room ? '· ' + c.room : ''}
        </div>
        <div class="class-header-code" style="position:relative;z-index:1">
          <div class="class-header-code-pill">Class code: ${c.code}</div>
        </div>
      </div>`;

    document.getElementById('createWorkBtns').classList.toggle('hidden', !isTeacher);
    document.getElementById('announceInputBar').classList.toggle('hidden', !isTeacher);
    document.getElementById('gradesTabBtn').classList.toggle('hidden', !isTeacher);

    switchClassTab('stream');
  } catch (error) {
    console.error('Error opening class:', error);
    showGlobalNotif('Error loading class: ' + error.message, 'error');
    navigate('home');
  }
}


/* ============================================================
   CLASS TABS
   ============================================================ */

function switchClassTab(tab) {
  ['stream', 'classwork', 'people', 'grades'].forEach(t =>
    document.getElementById(`tab-${t}`).classList.add('hidden'));
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(`tab-${tab}`).classList.remove('hidden');
  document.querySelector(`[data-tab="${tab}"]`)?.classList.add('active');

  if (tab === 'stream')    loadStream();
  if (tab === 'classwork') loadClasswork();
  if (tab === 'people')    loadPeople();
  if (tab === 'grades')    loadGrades();
}


/* ============================================================
   STREAM (announcements)
   ============================================================ */

async function loadStream() {
  try {
    const snap = await db.collection('classes').doc(currentClassId)
      .collection('announcements').orderBy('createdAt', 'desc').get();
    const el        = document.getElementById('streamList');
    const isTeacher = userRole === 'teacher';

    if (snap.empty) {
      el.innerHTML = `
        <div class="announcement-card" style="color:var(--gray-500);text-align:center;padding:32px">
          <p>Welcome to the class stream! 🎉</p>
        </div>`;
      return;
    }

    el.innerHTML = '';
    snap.forEach(doc => {
      const a    = doc.data();
      const date = a.createdAt
        ? new Date(a.createdAt.toDate()).toLocaleString()
        : 'Just now';

      el.innerHTML += `
        <div class="announcement-card">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
            <div style="display:flex;align-items:center;gap:12px">
              <div class="nav-avatar">${(a.authorName || 'T')[0].toUpperCase()}</div>
              <div>
                <div style="font-weight:700;font-size:13.5px">${a.authorName || a.author}</div>
                <div style="font-size:11px;color:var(--gray-400)">${date}</div>
              </div>
            </div>
            ${isTeacher
              ? `<button onclick="deleteAnnouncement('${doc.id}')"
                         class="btn-icon" style="color:var(--coral);font-size:12px">🗑 Delete</button>`
              : ''}
          </div>
          <p style="font-size:14px;line-height:1.7;white-space:pre-wrap;color:var(--gray-800)">${a.text}</p>
        </div>`;
    });
  } catch (error) {
    console.error('Error loading stream:', error);
    showGlobalNotif('Error loading announcements: ' + error.message, 'error');
  }
}

async function deleteAnnouncement(annId) {
  confirmDelete('Delete Announcement', 'Delete this announcement permanently?', async () => {
    try {
      await db.collection('classes').doc(currentClassId).collection('announcements').doc(annId).delete();
      loadStream();
      showGlobalNotif('Announcement deleted.', 'info');
    } catch (error) {
      console.error('Error deleting announcement:', error);
      showGlobalNotif('Error deleting announcement: ' + error.message, 'error');
    }
  });
}

function openAnnounceModal() { openModal('modalAnnounce'); }

async function postAnnouncement() {
  const text = document.getElementById('announceText').value.trim();
  if (!text) return;
  
  try {
    await db.collection('classes').doc(currentClassId).collection('announcements').add({
      text,
      author:     currentUser.email,
      authorName: userName,
      createdAt:  firebase.firestore.FieldValue.serverTimestamp()
    });
    
    closeModal('modalAnnounce');
    document.getElementById('announceText').value = '';
    loadStream();
    showGlobalNotif('Announcement posted!');
  } catch (error) {
    console.error('Error posting announcement:', error);
    showGlobalNotif('Error posting announcement: ' + error.message, 'error');
  }
}


/* ============================================================
   CLASSWORK
   ============================================================ */

function toggleCreateMenu() {
  document.getElementById('createMenu').classList.toggle('hidden');
}

function openCreateWork(type) {
  currentEditWorkType = type;
  currentWorkType     = type;
  document.getElementById('createWorkTitle').textContent =
    type === 'assignment' ? 'Create Assignment' :
    type === 'quiz'       ? 'Create Quiz'       : 'Create Exam';
  
  ['workTitle', 'workDesc'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('workPoints').value  = '100';
  document.getElementById('workDueDate').value = '';
  document.getElementById('workDueTime').value = '23:59';

  const qSection = document.getElementById('questionBuilderSection');
  if (type === 'quiz' || type === 'exam') {
    qSection.classList.remove('hidden');
    questions = [];
    document.getElementById('questionsContainer').innerHTML = '';
    addQuestion();
  } else {
    qSection.classList.add('hidden');
    questions = [];
  }
  document.getElementById('createMenu').classList.add('hidden');
  openModal('modalCreateWork');
}

function addQuestion() {
  const idx = questions.length;
  questions.push({ text: '', type: 'multiple', options: ['', '', '', ''], correct: 0, points: 10 });
  renderQuestion(idx);
}

function renderQuestion(idx) {
  const container = document.getElementById('questionsContainer');
  const q         = questions[idx];
  const existingEl = document.getElementById(`q-card-${idx}`);

  const html = `
    <div class="question-card" id="q-card-${idx}">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
        <span style="font-size:12px;font-weight:800;color:var(--gray-400);text-transform:uppercase">Q${idx + 1}</span>
        <input class="input-field" style="flex:1"
               placeholder="Question text"
               value="${q.text || ''}"
               oninput="questions[${idx}].text=this.value">
        <input class="grade-input" type="number" value="${q.points}"
               title="Points for this question"
               oninput="questions[${idx}].points=parseInt(this.value)||0">
        <button onclick="removeQuestion(${idx})"
                style="color:var(--coral);background:none;border:none;cursor:pointer;font-size:20px;line-height:1">×</button>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:8px">
        <select class="form-select" style="width:auto"
                onchange="questions[${idx}].type=this.value;renderQuestion(${idx})">
          <option value="multiple"  ${q.type === 'multiple'  ? 'selected' : ''}>Multiple Choice</option>
          <option value="truefalse" ${q.type === 'truefalse' ? 'selected' : ''}>True / False</option>
          <option value="short"     ${q.type === 'short'     ? 'selected' : ''}>Short Answer</option>
        </select>
      </div>
      ${q.type === 'multiple'
        ? q.options.map((opt, oi) => `
            <div class="option-row">
              <input type="radio" class="radio-correct" name="correct-${idx}"
                     ${q.correct === oi ? 'checked' : ''}
                     onchange="questions[${idx}].correct=${oi}"
                     title="Mark as correct answer">
              <input class="input-field" style="flex:1"
                     placeholder="Option ${oi + 1}"
                     value="${opt || ''}"
                     oninput="questions[${idx}].options[${oi}]=this.value">
            </div>`).join('')
        : ''}
      ${q.type === 'truefalse' ? `
        <div class="option-row">
          <input type="radio" class="radio-correct" name="correct-${idx}"
                 ${q.correct === 0 ? 'checked' : ''} onchange="questions[${idx}].correct=0">
          <span>True</span>
        </div>
        <div class="option-row">
          <input type="radio" class="radio-correct" name="correct-${idx}"
                 ${q.correct === 1 ? 'checked' : ''} onchange="questions[${idx}].correct=1">
          <span>False</span>
        </div>` : ''}
      ${q.type === 'short' ? `
        <div class="option-row">
          <input class="input-field" style="flex:1"
                 placeholder="Answer key (for reference)"
                 value="${q.answerKey || ''}"
                 oninput="questions[${idx}].answerKey=this.value">
        </div>` : ''}
    </div>`;

  if (existingEl) existingEl.outerHTML = html;
  else container.insertAdjacentHTML('beforeend', html);
}

function removeQuestion(idx) {
  questions.splice(idx, 1);
  document.getElementById('questionsContainer').innerHTML = '';
  questions.forEach((_, i) => renderQuestion(i));
}

async function saveWork() {
  const title = document.getElementById('workTitle').value.trim();
  if (!title) return alert('Title is required');
  const dueDate = document.getElementById('workDueDate').value;
  const dueTime = document.getElementById('workDueTime').value;
  const dueStr  = dueDate ? `${dueDate}T${dueTime}` : null;

  const data = {
    title, type: currentEditWorkType,
    description: document.getElementById('workDesc').value.trim(),
    points:      parseInt(document.getElementById('workPoints').value) || 100,
    due:         dueStr,
    createdAt:   firebase.firestore.FieldValue.serverTimestamp(),
    teacherId:   currentUser.uid
  };

  if (currentEditWorkType === 'quiz' || currentEditWorkType === 'exam') {
    if (questions.length === 0) return alert('Add at least one question');
    data.questions = questions.map(q => ({ ...q }));
  }

  try {
    await db.collection('classes').doc(currentClassId)
      .collection('assignments').add(data);

    closeModal('modalCreateWork');
    showGlobalNotif(`${currentEditWorkType.charAt(0).toUpperCase() + currentEditWorkType.slice(1)} created!`);
    loadClasswork();
  } catch (error) {
    console.error('Error saving work:', error);
    showGlobalNotif('Error creating assignment: ' + error.message, 'error');
  }
}

async function deleteAssignment(assignId, title) {
  confirmDelete('Delete Assignment',
    `Delete "${title}"? All student submissions will also be removed.`,
    async () => {
      try {
        const subsSnap = await db.collection('classes').doc(currentClassId)
          .collection('assignments').doc(assignId).collection('subs').get();
        for (const s of subsSnap.docs) await s.ref.delete();
        await db.collection('classes').doc(currentClassId).collection('assignments').doc(assignId).delete();
        loadClasswork();
        showGlobalNotif('Assignment deleted.', 'info');
      } catch (error) {
        console.error('Error deleting assignment:', error);
        showGlobalNotif('Error deleting assignment: ' + error.message, 'error');
      }
    });
}

async function loadClasswork() {
  try {
    const snap = await db.collection('classes').doc(currentClassId)
      .collection('assignments').orderBy('createdAt', 'desc').get();
    const list      = document.getElementById('classworkList');
    const empty     = document.getElementById('emptyClasswork');
    list.innerHTML  = '';
    if (snap.empty) { empty.classList.remove('hidden'); return; }
    empty.classList.add('hidden');

    const isTeacher = userRole === 'teacher';

    for (const doc of snap.docs) {
      const a   = doc.data();
      const due = a.due
        ? new Date(a.due).toLocaleDateString('en-US',
            { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })
        : 'No due date';
      const isPast  = a.due && new Date(a.due) < new Date();
      const typeIcon = a.type === 'quiz' ? '❓' : a.type === 'exam' ? '📋' : '📄';
      const iconBg   = a.type === 'quiz' ? 'var(--sage)' : a.type === 'exam' ? 'var(--coral)' : 'var(--primary)';

      let statusHtml = '', actionHtml = '';

      if (isTeacher) {
        const subs      = await db.collection('classes').doc(currentClassId)
          .collection('assignments').doc(doc.id).collection('subs').get();
        const classDoc  = await db.collection('classes').doc(currentClassId).get();
        const total     = (classDoc.data().students || []).length;
        const graded    = subs.docs.filter(d => d.data().grade !== null && d.data().grade !== undefined).length;
        statusHtml = `<span class="badge badge-submitted">${subs.size}/${total} submitted · ${graded} graded</span>`;
        actionHtml = `
          <button onclick="viewSubmissions('${doc.id}','${(a.title || '').replace(/'/g, "\\'")}',${a.points})"
                  class="btn-primary" style="padding:5px 13px;font-size:12px">View</button>
          <button onclick="deleteAssignment('${doc.id}','${(a.title || '').replace(/'/g, "\\'")}')"
                  class="btn-danger" style="padding:5px 9px;font-size:12px">🗑</button>`;
      } else {
        const subSnap = await db.collection('classes').doc(currentClassId)
          .collection('assignments').doc(doc.id).collection('subs')
          .where('student', '==', currentUser.email).get();

        if (!subSnap.empty) {
          const sub = subSnap.docs[0].data();
          statusHtml = (sub.grade !== null && sub.grade !== undefined)
            ? `<span class="badge badge-graded">${sub.grade}/${a.points} pts</span>`
            : `<span class="badge badge-submitted">Submitted</span>`;
          actionHtml = `
            <button onclick="viewMySubmission('${doc.id}','${subSnap.docs[0].id}')"
                    class="btn-secondary" style="padding:5px 13px;font-size:12px">View</button>`;
        } else {
          statusHtml = isPast
            ? `<span class="badge badge-missing">Missing</span>`
            : `<span class="badge badge-missing">Not submitted</span>`;
          actionHtml = `
            <button onclick="openSubmit('${doc.id}','${(a.title || '').replace(/'/g, "\\'")}',${a.points},'${a.type || 'assignment'}')"
                    class="btn-primary" style="padding:5px 13px;font-size:12px">Turn in</button>`;
        }
      }

      const descHtml = a.description
        ? `<div style="font-size:12px;color:var(--gray-500);margin-top:6px;padding:8px 12px;
                       background:var(--gray-50);border-radius:var(--r-sm)">${a.description}</div>`
        : '';

      list.innerHTML += `
        <div class="assignment-item">
          <div class="assignment-header">
            <div class="assignment-icon" style="background:${iconBg}">${typeIcon}</div>
            <div class="assignment-info">
              <div class="assignment-title">${a.title || 'Untitled'}</div>
              <div class="assignment-meta">
                ${a.type ? a.type.charAt(0).toUpperCase() + a.type.slice(1) + ' · ' : ''}
                ${a.points} pts · Due ${due}
                ${(a.type === 'quiz' || a.type === 'exam') && a.questions
                  ? ` · ${a.questions.length} questions` : ''}
              </div>
              ${descHtml}
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
              ${statusHtml}
              ${actionHtml}
            </div>
          </div>
        </div>`;
    }
  } catch (error) {
    console.error('Error loading classwork:', error);
    showGlobalNotif('Error loading classwork: ' + error.message, 'error');
  }
}


/* ============================================================
   SUBMIT WORK
   ============================================================ */

function openSubmit(assignId, title, points, type) {
  currentAssignId     = assignId;
  currentAssignPoints = points;
  currentWorkType     = type;
  document.getElementById('submitModalTitle').textContent = `Turn in: ${title}`;
  document.getElementById('submitAnswer').value = '';
  selectedFile = null;
  document.getElementById('filePreview').innerHTML = '';
  document.getElementById('fileInput').value       = '';

  const quizArea = document.getElementById('submitQuizArea');
  const textArea = document.getElementById('submitTextArea');

  if (type === 'quiz' || type === 'exam') {
    textArea.classList.add('hidden');
    quizArea.classList.remove('hidden');
    loadQuizForm(assignId);
  } else {
    textArea.classList.remove('hidden');
    quizArea.classList.add('hidden');
  }
  openModal('modalSubmit');
}

async function loadQuizForm(assignId) {
  try {
    const doc = await db.collection('classes').doc(currentClassId)
      .collection('assignments').doc(assignId).get();
    const a   = doc.data();
    const qs  = a.questions || [];

    document.getElementById('submitQuizArea').innerHTML = `
      <div style="margin-bottom:16px;padding:12px 16px;background:var(--primary-light);
                  border-radius:var(--r-sm);font-size:13.5px;color:var(--primary)">
        <strong>${a.title}</strong> · ${a.points} pts · ${qs.length} questions
      </div>
      ${qs.map((q, i) => `
        <div style="margin-bottom:18px;padding:16px;background:var(--gray-50);
                    border-radius:var(--r-md);border:1px solid var(--gray-200)">
          <div style="font-weight:700;margin-bottom:12px;font-size:14.5px">
            ${i + 1}. ${q.text}
            <span style="color:var(--gray-400);font-size:12px;font-weight:400"> (${q.points} pts)</span>
          </div>
          ${q.type === 'multiple'
            ? q.options.map((opt, oi) => `
                <label class="quiz-option">
                  <input type="radio" name="quiz-q${i}" value="${oi}">
                  <span>${opt || 'Option ' + (oi + 1)}</span>
                </label>`).join('')
            : ''}
          ${q.type === 'truefalse' ? `
            <label class="quiz-option"><input type="radio" name="quiz-q${i}" value="0"><span>True</span></label>
            <label class="quiz-option"><input type="radio" name="quiz-q${i}" value="1"><span>False</span></label>` : ''}
          ${q.type === 'short'
            ? `<input class="input-field" id="short-${i}" placeholder="Your answer…">` : ''}
        </div>`).join('')}
      <div style="margin-top:16px">
        <label class="form-label">Attach file (optional)</label>
        <div class="file-drop-zone"
             onclick="document.getElementById('fileInput').click()"
             ondragover="this.classList.add('dragover');event.preventDefault()"
             ondragleave="this.classList.remove('dragover')"
             ondrop="handleFileDrop(event)">
          <svg width="26" height="26" fill="none" stroke="var(--gray-400)" stroke-width="1.5"
               viewBox="0 0 24 24" style="margin:0 auto 8px">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
          </svg>
          <p style="font-size:13px;color:var(--gray-500)">Click to upload or drag & drop</p>
          <div id="filePreview" style="margin-top:8px"></div>
        </div>
      </div>`;
  } catch (error) {
    console.error('Error loading quiz form:', error);
    showGlobalNotif('Error loading quiz: ' + error.message, 'error');
  }
}

async function submitWork() {
  let fileUrl = '', fileName = '';

  if (selectedFile) {
    try {
      const ref = storage.ref(`subs/${currentUser.uid}/${Date.now()}_${selectedFile.name}`);
      await ref.put(selectedFile);
      fileUrl  = await ref.getDownloadURL();
      fileName = selectedFile.name;
    } catch (e) { 
      console.warn('Storage upload failed', e);
      showGlobalNotif('File upload failed, continuing without attachment', 'error');
    }
  }

  let answer = '', quizAnswers = null, autoScore = null;

  try {
    if (currentWorkType === 'quiz' || currentWorkType === 'exam') {
      const doc = await db.collection('classes').doc(currentClassId)
        .collection('assignments').doc(currentAssignId).get();
      const qs  = doc.data().questions || [];
      quizAnswers = [];
      let score = 0;

      for (let i = 0; i < qs.length; i++) {
        const q = qs[i];
        let studentAnswer = null;
        if (q.type === 'short') {
          studentAnswer = document.getElementById(`short-${i}`)?.value || '';
        } else {
          const radio = document.querySelector(`input[name="quiz-q${i}"]:checked`);
          studentAnswer = radio ? parseInt(radio.value) : null;
        }
        const isCorrect = q.type !== 'short' && studentAnswer !== null && studentAnswer === q.correct;
        if (isCorrect) score += q.points;
        quizAnswers.push({ q: q.text, answer: studentAnswer, correct: q.correct, isCorrect, points: q.points, type: q.type });
      }
      autoScore = score;
      answer    = `Quiz submitted. Score: ${score}/${currentAssignPoints}`;
    } else {
      answer = document.getElementById('submitAnswer').value.trim();
    }

    await db.collection('classes').doc(currentClassId)
      .collection('assignments').doc(currentAssignId)
      .collection('subs').add({
        student:      currentUser.email,
        studentName:  userName,
        answer, file: fileUrl, fileName,
        quizAnswers,
        grade:        autoScore,
        submittedAt:  firebase.firestore.FieldValue.serverTimestamp()
      });

    closeModal('modalSubmit');
    showGlobalNotif(
      autoScore !== null
        ? `Submitted! Score: ${autoScore}/${currentAssignPoints}`
        : 'Assignment turned in! ✓'
    );
    loadClasswork();
  } catch (error) {
    console.error('Error submitting work:', error);
    showGlobalNotif('Error submitting work: ' + error.message, 'error');
  }
}

function handleFileSelect(e) { selectedFile = e.target.files[0]; showFilePreview(); }
function handleFileDrop(e) {
  e.preventDefault();
  document.querySelectorAll('.file-drop-zone').forEach(z => z.classList.remove('dragover'));
  selectedFile = e.dataTransfer.files[0];
  showFilePreview();
}
function showFilePreview() {
  if (!selectedFile) return;
  document.querySelectorAll('#filePreview').forEach(el => {
    el.innerHTML = `
      <div style="display:inline-flex;align-items:center;gap:8px;padding:7px 12px;
                  background:var(--primary-light);border-radius:var(--r-sm);
                  font-size:12.5px;color:var(--primary)">
        📎 ${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)
        <span onclick="selectedFile=null;document.querySelectorAll('#filePreview').forEach(el=>el.innerHTML='')"
              style="cursor:pointer;color:var(--coral)">×</span>
      </div>`;
  });
}


/* ============================================================
   VIEW MY SUBMISSION (student)
   ============================================================ */

async function viewMySubmission(assignId, subId) {
  try {
    const subDoc  = await db.collection('classes').doc(currentClassId)
      .collection('assignments').doc(assignId).collection('subs').doc(subId).get();
    const sub     = subDoc.data();
    const assignDoc = await db.collection('classes').doc(currentClassId)
      .collection('assignments').doc(assignId).get();
    const a       = assignDoc.data();

    let content = `
      <div style="background:var(--surface);border:1px solid var(--gray-200);border-radius:var(--r-md);padding:24px;margin-bottom:16px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
          <h3 style="font-size:18px;font-weight:800;font-family:'Lora',serif">${a.title}</h3>
          ${sub.grade !== null && sub.grade !== undefined
            ? `<div style="text-align:right">
                 <div style="font-size:28px;font-weight:800;color:var(--primary);font-family:'Lora',serif">
                   ${sub.grade}/${a.points}
                 </div>
                 <div style="font-size:12px;color:var(--gray-400)">${Math.round(sub.grade / a.points * 100)}%</div>
               </div>`
            : '<span class="badge badge-submitted">Submitted — awaiting grade</span>'}
        </div>`;

    if (sub.quizAnswers) {
      content += sub.quizAnswers.map((qa, i) => `
        <div style="margin-bottom:10px;padding:12px;border-radius:var(--r-sm);
                    background:${qa.isCorrect
                      ? 'var(--sage-light)'
                      : qa.type === 'short' ? 'var(--amber-light)' : 'var(--coral-light)'}">
          <div style="font-weight:700;margin-bottom:4px;font-size:13.5px">${i + 1}. ${qa.q}</div>
          <div style="font-size:13px">
            Your answer: <strong>${typeof qa.answer === 'number'
              ? (qa.type === 'truefalse' ? (qa.answer === 0 ? 'True' : 'False') : qa.answer)
              : qa.answer || '—'}</strong>
          </div>
          ${qa.type !== 'short'
            ? `<div style="font-size:13px">
                 Correct: <strong>${qa.type === 'truefalse'
                   ? (qa.correct === 0 ? 'True' : 'False') : qa.correct}</strong>
                 ${qa.isCorrect ? '✓' : '✗'}
               </div>` : ''}
        </div>`).join('');
    } else {
      content += `
        <div style="margin-bottom:14px">
          <label style="font-size:11px;font-weight:800;color:var(--gray-400);text-transform:uppercase;
                        letter-spacing:.06em">Your Answer</label>
          <div style="margin-top:7px;padding:12px;background:var(--gray-50);border-radius:var(--r-sm);
                      font-size:14px;line-height:1.7;white-space:pre-wrap">
            ${sub.answer || 'No text answer'}
          </div>
        </div>`;
      if (sub.file)
        content += `<a href="${sub.file}" target="_blank" class="file-chip">📎 ${sub.fileName || 'View attached file'}</a>`;
    }

    if (sub.file && sub.quizAnswers)
      content += `<div style="margin-top:10px"><a href="${sub.file}" target="_blank" class="file-chip">📎 ${sub.fileName || 'View attached file'}</a></div>`;

    content += '</div>';

    document.getElementById('assignDetailContent').innerHTML = `
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:20px">
        <button onclick="navigate('class');switchClassTab('classwork')"
                class="btn-secondary" style="padding:6px 14px;font-size:12.5px">← Back</button>
        <h2 style="font-size:20px;font-weight:800;font-family:'Lora',serif">My Submission</h2>
      </div>${content}`;

    ['homeView', 'todoView', 'classView'].forEach(v =>
      document.getElementById(v).classList.add('hidden'));
    document.getElementById('assignDetailView').classList.remove('hidden');
  } catch (error) {
    console.error('Error viewing submission:', error);
    showGlobalNotif('Error loading submission: ' + error.message, 'error');
  }
}


/* ============================================================
   VIEW SUBMISSIONS (teacher)
   ============================================================ */

async function viewSubmissions(assignId, title, points) {
  currentAssignId     = assignId;
  currentAssignPoints = points;
  document.getElementById('submissionsTitle').textContent = title;

  try {
    const snap      = await db.collection('classes').doc(currentClassId)
      .collection('assignments').doc(assignId).collection('subs').get();
    const classDoc  = await db.collection('classes').doc(currentClassId).get();
    const total     = (classDoc.data().students || []).length;
    const graded    = snap.docs.filter(d => d.data().grade !== null && d.data().grade !== undefined).length;

    document.getElementById('submissionStats').innerHTML = `
      <span class="badge badge-submitted" style="margin-right:6px">${snap.size} submitted</span>
      <span class="badge badge-graded"    style="margin-right:6px">${graded} graded</span>
      <span class="badge badge-missing">${total - snap.size} missing</span>`;

    const list = document.getElementById('submissionsList');
    if (snap.empty) {
      list.innerHTML = '<div class="empty-state"><h3>No submissions yet</h3></div>';
      openModal('modalSubmissions');
      return;
    }

    list.innerHTML = '';
    snap.forEach(doc => {
      const s        = doc.data();
      const date     = s.submittedAt ? new Date(s.submittedAt.toDate()).toLocaleString() : 'N/A';
      const hasGrade = s.grade !== null && s.grade !== undefined;

      let bodyContent = '';
      if (s.quizAnswers) {
        bodyContent = `<div>${s.quizAnswers.map((qa, i) => `
          <div style="padding:5px 9px;margin-bottom:3px;border-radius:var(--r-sm);
                      background:${qa.isCorrect ? 'var(--sage-light)' : qa.type === 'short' ? 'var(--amber-light)' : 'var(--coral-light)'}">
            <span style="font-size:12px;font-weight:700">Q${i + 1}:</span>
            <span style="font-size:12px"> ${qa.q} </span>
            <span style="font-size:12px;float:right">${qa.isCorrect ? '✓' : qa.type === 'short' ? '?' : '✗'}</span>
          </div>`).join('')}</div>`;
      } else {
        bodyContent = `
          <div style="font-size:11px;color:var(--gray-400);font-weight:800;text-transform:uppercase;
                      letter-spacing:.06em;margin-bottom:5px">Answer</div>
          <div style="padding:10px;background:var(--gray-50);border-radius:var(--r-sm);
                      font-size:13px;line-height:1.6;white-space:pre-wrap;max-height:120px;overflow-y:auto">
            ${s.answer || '<em style="color:var(--gray-400)">No text</em>'}
          </div>
          ${s.file ? `<a href="${s.file}" target="_blank" class="file-chip">📎 ${s.fileName || 'View file'}</a>` : ''}`;
      }
      if (s.file && s.quizAnswers)
        bodyContent += `<a href="${s.file}" target="_blank" class="file-chip" style="margin-top:6px">📎 ${s.fileName || 'View file'}</a>`;

      list.innerHTML += `
        <div class="submission-card">
          <div class="submission-card-header">
            <div style="display:flex;align-items:center;gap:10px">
              <div class="person-avatar" style="background:var(--primary)">
                ${(s.studentName || s.student || '?')[0].toUpperCase()}
              </div>
              <div>
                <div style="font-weight:700;font-size:13.5px">${s.studentName || s.student}</div>
                <div style="font-size:11px;color:var(--gray-400)">${date}</div>
              </div>
            </div>
            <div class="grade-input-group">
              <input id="grade-${doc.id}" class="grade-input" type="number"
                     value="${hasGrade ? s.grade : ''}"
                     placeholder="—" title="Grade out of ${points}">
              <span style="font-size:12px;color:var(--gray-500)">/ ${points}</span>
              <button onclick="saveGrade('${assignId}','${doc.id}')"
                      class="btn-green" style="padding:5px 12px;font-size:12px">
                ${hasGrade ? 'Update' : 'Grade'}
              </button>
            </div>
          </div>
          <div class="submission-card-body">${bodyContent}</div>
        </div>`;
    });

    openModal('modalSubmissions');
  } catch (error) {
    console.error('Error loading submissions:', error);
    showGlobalNotif('Error loading submissions: ' + error.message, 'error');
  }
}

async function saveGrade(assignId, subId) {
  const input = document.getElementById(`grade-${subId}`);
  const grade = parseFloat(input.value);
  if (isNaN(grade)) return alert('Enter a valid grade');
  
  try {
    await db.collection('classes').doc(currentClassId)
      .collection('assignments').doc(assignId).collection('subs').doc(subId)
      .update({ grade });
    input.style.borderColor = 'var(--sage)';
    showGlobalNotif('Grade saved!');
  } catch (error) {
    console.error('Error saving grade:', error);
    showGlobalNotif('Error saving grade: ' + error.message, 'error');
  }
}


/* ============================================================
   PEOPLE TAB
   ============================================================ */

async function loadPeople() {
  try {
    const doc    = await db.collection('classes').doc(currentClassId).get();
    const c      = doc.data();
    const colors = ['#5b73e8', '#43b07a', '#e05c5c', '#8b5cf6', '#e8a23a'];

    document.getElementById('teacherListEl').innerHTML = `
      <div class="person-item">
        <div class="person-avatar" style="background:var(--primary)">
          ${(c.teacherName || c.teacher || 'T')[0].toUpperCase()}
        </div>
        <div>
          <div style="font-size:13.5px;font-weight:600">${c.teacherName || c.teacher}</div>
          <div style="font-size:11px;color:var(--gray-400)">${c.teacher}</div>
        </div>
      </div>`;

    const students = c.students || [];
    document.getElementById('studentCount').textContent = `(${students.length})`;
    document.getElementById('studentListEl').innerHTML = students.length === 0
      ? '<p style="font-size:13px;color:var(--gray-400)">No students enrolled yet</p>'
      : students.map((email, i) => `
          <div class="person-item">
            <div class="person-avatar" style="background:${colors[i % colors.length]}">
              ${email[0].toUpperCase()}
            </div>
            <div style="font-size:13.5px">${email}</div>
          </div>`).join('');
  } catch (error) {
    console.error('Error loading people:', error);
    showGlobalNotif('Error loading class members: ' + error.message, 'error');
  }
}


/* ============================================================
   GRADES TAB (teacher)
   ============================================================ */

async function loadGrades() {
  try {
    const classDoc  = await db.collection('classes').doc(currentClassId).get();
    const students  = classDoc.data().students || [];
    const assignSnap = await db.collection('classes').doc(currentClassId)
      .collection('assignments').orderBy('createdAt', 'asc').get();

    if (assignSnap.empty) {
      document.getElementById('gradesContent').innerHTML =
        '<div class="empty-state"><h3>No assignments yet</h3></div>';
      return;
    }
    if (students.length === 0) {
      document.getElementById('gradesContent').innerHTML =
        '<div class="empty-state"><h3>No students enrolled</h3></div>';
      return;
    }

    const maxTotal = assignSnap.docs.reduce((sum, d) => sum + (d.data().points || 0), 0);
    let html = `
      <table class="grades-table">
        <thead>
          <tr>
            <th>Student</th>
            ${assignSnap.docs.map(d => `
              <th>${d.data().title}
                <br><span style="font-weight:400;text-transform:none;letter-spacing:0">
                  ${d.data().points} pts
                </span>
              </th>`).join('')}
            <th>Total</th>
          </tr>
        </thead>
        <tbody>`;

    for (const student of students) {
      let row = `<tr><td>
        <div style="display:flex;align-items:center;gap:8px">
          <div class="person-avatar" style="background:var(--primary);width:26px;height:26px;font-size:11px">
            ${student[0].toUpperCase()}
          </div>
          ${student}
        </div>
      </td>`;

      let earnedTotal = 0;
      for (const assignDoc of assignSnap.docs) {
        const subSnap = await db.collection('classes').doc(currentClassId)
          .collection('assignments').doc(assignDoc.id).collection('subs')
          .where('student', '==', student).get();

        if (subSnap.empty) {
          row += `<td><span class="badge badge-missing">—</span></td>`;
        } else {
          const sub = subSnap.docs[0].data();
          if (sub.grade !== null && sub.grade !== undefined) {
            const pct   = Math.round((sub.grade / assignDoc.data().points) * 100);
            const color = pct >= 75 ? 'var(--sage)' : pct >= 50 ? 'var(--amber)' : 'var(--coral)';
            row += `<td>
              <span style="color:${color};font-weight:700">${sub.grade}</span>
              <span style="color:var(--gray-400);font-size:11px">/${assignDoc.data().points}</span>
            </td>`;
            earnedTotal += sub.grade;
          } else {
            row += `<td><span class="badge badge-submitted">Sub</span></td>`;
          }
        }
      }

      const totalPct   = maxTotal > 0 ? Math.round((earnedTotal / maxTotal) * 100) : 0;
      const totalColor = totalPct >= 75 ? 'var(--sage)' : totalPct >= 50 ? 'var(--amber)' : 'var(--coral)';
      row += `<td>
        <strong style="color:${totalColor}">${earnedTotal}/${maxTotal}</strong>
        <span style="font-size:11px;color:var(--gray-400)"> (${totalPct}%)</span>
      </td></tr>`;
      html += row;
    }

    html += '</tbody></table>';
    document.getElementById('gradesContent').innerHTML = html;
  } catch (error) {
    console.error('Error loading grades:', error);
    showGlobalNotif('Error loading grades: ' + error.message, 'error');
  }
}


/* ============================================================
   TO-DO VIEW
   ============================================================ */

let allTodoItems      = [];
let currentTodoFilter = 'all';

function filterTodo(type, btn) {
  currentTodoFilter = type;
  document.querySelectorAll('.todo-filter-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderTodo();
}

async function loadTodo() {
  const list = document.getElementById('todoList');
  list.innerHTML = `
    <div style="color:var(--gray-400);font-size:13.5px;padding:20px;text-align:center">
      <div style="display:inline-block;width:22px;height:22px;border:3px solid var(--primary);
                  border-top-color:transparent;border-radius:50%;
                  animation:spin .8s linear infinite;margin-right:8px;vertical-align:middle"></div>
      Loading…
    </div>`;

  allTodoItems = [];
  
  try {
    const classSnap = await db.collection('classes').get();

    for (const classDoc of classSnap.docs) {
      const c = classDoc.data();
      if (userRole === 'student' && (!c.students || !c.students.includes(currentUser.email))) continue;
      if (userRole === 'teacher' && c.teacherId !== currentUser.uid) continue;

      const assignSnap = await db.collection('classes').doc(classDoc.id).collection('assignments').get();
      const color      = getClassColor(classDoc.id);

      for (const aDoc of assignSnap.docs) {
        const a = aDoc.data();

        if (userRole === 'student') {
          const subSnap = await db.collection('classes').doc(classDoc.id)
            .collection('assignments').doc(aDoc.id).collection('subs')
            .where('student', '==', currentUser.email).get();
          if (subSnap.empty) {
            allTodoItems.push({
              classId: classDoc.id, className: c.name,
              assignId: aDoc.id, title: a.title,
              due: a.due, points: a.points,
              type: a.type || 'assignment',
              color: color.accent
            });
          }
        } else {
          const subsSnap = await db.collection('classes').doc(classDoc.id)
            .collection('assignments').doc(aDoc.id).collection('subs').get();
          const ungradedCount = subsSnap.docs.filter(d =>
            d.data().grade === null || d.data().grade === undefined).length;
          if (ungradedCount > 0) {
            allTodoItems.push({
              classId: classDoc.id, className: c.name,
              assignId: aDoc.id, title: a.title,
              due: a.due, points: a.points,
              type: a.type || 'assignment',
              ungradedCount, color: color.accent
            });
          }
        }
      }
    }

    allTodoItems.sort((a, b) => {
      if (!a.due && !b.due) return 0;
      if (!a.due) return 1;
      if (!b.due) return -1;
      return new Date(a.due) - new Date(b.due);
    });

    renderTodo();
  } catch (error) {
    console.error('Error loading todo:', error);
    list.innerHTML = '<div class="empty-state"><h3>Error loading tasks</h3><p>' + error.message + '</p></div>';
  }
}

function getDueInfo(due) {
  if (!due) return { label: 'No due date', cls: 'todo-due-nodate', days: null };
  const now      = new Date();
  const dueDate  = new Date(due);
  const diffDays = Math.ceil((dueDate - now) / (1000 * 60 * 60 * 24));
  if (diffDays < 0)   return { label: 'Past due',        cls: 'todo-due-overdue',  days: diffDays };
  if (diffDays === 0) return { label: 'Due today',        cls: 'todo-due-today',    days: 0 };
  if (diffDays === 1) return { label: 'Due tomorrow',     cls: 'todo-due-tomorrow', days: 1 };
  if (diffDays <= 7)  return { label: `Due in ${diffDays} days`, cls: 'todo-due-upcoming', days: diffDays };
  const fmt = dueDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return { label: `Due ${fmt}`, cls: 'todo-due-upcoming', days: diffDays };
}

function renderTodo() {
  const list     = document.getElementById('todoList');
  const now      = new Date();
  const filtered = currentTodoFilter === 'all'
    ? allTodoItems
    : allTodoItems.filter(i => i.type === currentTodoFilter);

  const overdue  = allTodoItems.filter(i => i.due && new Date(i.due) < now).length;
  const today    = allTodoItems.filter(i => {
    if (!i.due) return false;
    return new Date(i.due).toDateString() === now.toDateString();
  }).length;
  const upcoming = allTodoItems.filter(i => {
    if (!i.due) return false;
    const diff = Math.ceil((new Date(i.due) - now) / (1000 * 60 * 60 * 24));
    return diff > 0 && diff <= 7;
  }).length;

  document.getElementById('todoStatsBar').innerHTML = `
    <div class="todo-stat">
      <div class="todo-stat-num" style="color:var(--primary)">${allTodoItems.length}</div>
      <div class="todo-stat-label">Pending</div>
    </div>
    <div class="todo-stat">
      <div class="todo-stat-num" style="color:var(--coral)">${overdue}</div>
      <div class="todo-stat-label">Past Due</div>
    </div>
    <div class="todo-stat">
      <div class="todo-stat-num" style="color:var(--amber)">${today}</div>
      <div class="todo-stat-label">Due Today</div>
    </div>
    <div class="todo-stat">
      <div class="todo-stat-num" style="color:var(--sage)">${upcoming}</div>
      <div class="todo-stat-label">This Week</div>
    </div>`;

  if (filtered.length === 0) {
    list.innerHTML = `
      <div class="empty-state" style="margin-top:20px">
        <svg width="64" height="64" fill="none" stroke="var(--gray-300)" stroke-width="1.5" viewBox="0 0 24 24">
          <rect x="9" y="9" width="13" height="13" rx="2"/>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
        </svg>
        <h3>${userRole === 'teacher' ? 'Nothing to grade! 🎉' : 'All caught up! 🎉'}</h3>
        <p>${currentTodoFilter !== 'all' ? `No ${currentTodoFilter}s pending` :
            userRole === 'teacher' ? 'All submissions graded' : 'No pending work'}</p>
      </div>`;
    return;
  }

  const groups = [
    { key: 'overdue',   label: 'Past Due',      color: '#2a2624',       emoji: '⚠️',  items: [] },
    { key: 'today',     label: 'Due Today',      color: 'var(--coral)',    emoji: '🔥',  items: [] },
    { key: 'tomorrow',  label: 'Due Tomorrow',   color: 'var(--amber)', emoji: '⏰',  items: [] },
    { key: 'week',      label: 'This Week',      color: 'var(--sage)',  emoji: '📅',  items: [] },
    { key: 'later',     label: 'Upcoming',       color: 'var(--primary)', emoji: '📌', items: [] },
    { key: 'none',      label: 'No Due Date',    color: 'var(--gray-400)', emoji: '📋', items: [] },
  ];

  filtered.forEach(item => {
    if (!item.due) { groups[5].items.push(item); return; }
    const d        = new Date(item.due);
    const diffDays = Math.ceil((d - now) / (1000 * 60 * 60 * 24));
    if (diffDays < 0)       groups[0].items.push(item);
    else if (diffDays === 0) groups[1].items.push(item);
    else if (diffDays === 1) groups[2].items.push(item);
    else if (diffDays <= 7)  groups[3].items.push(item);
    else                     groups[4].items.push(item);
  });

  const typeConfig = {
    assignment: { icon: '📄', bg: 'var(--primary)', label: 'Assignment' },
    quiz:       { icon: '❓', bg: 'var(--sage)',   label: 'Quiz' },
    exam:       { icon: '📋', bg: 'var(--coral)',     label: 'Exam' },
  };

  let html = '';
  groups.forEach(group => {
    if (group.items.length === 0) return;
    html += `
      <div class="todo-section-header">
        <div class="todo-section-icon" style="background:${group.color}18">
          <span style="font-size:14px">${group.emoji}</span>
        </div>
        <span class="todo-section-title" style="color:${group.color}">${group.label}</span>
        <span class="todo-section-count">${group.items.length} item${group.items.length > 1 ? 's' : ''}</span>
      </div>`;

    group.items.forEach(item => {
      const due    = getDueInfo(item.due);
      const tc     = typeConfig[item.type] || typeConfig.assignment;
      const dueTime = item.due ? new Date(item.due).toLocaleTimeString('en-US',
        { hour: '2-digit', minute: '2-digit' }) : '';
      const dueDateStr = item.due ? new Date(item.due).toLocaleDateString('en-US',
        { month: 'short', day: 'numeric' }) : '';

      html += `
        <div class="todo-card"
             onclick="openClass('${item.classId}').then(()=>switchClassTab('classwork'))">
          <div class="todo-card-accent" style="background:${item.color}"></div>
          <div class="todo-card-body">
            <div class="todo-card-type-icon" style="background:${tc.bg}">${tc.icon}</div>
            <div class="todo-card-info">
              <div class="todo-card-class">${item.className}</div>
              <div class="todo-card-title">${item.title}</div>
              <div class="todo-card-meta">
                ${tc.label} · ${item.points} pts
                ${item.ungradedCount ? ` · ${item.ungradedCount} ungraded` : ''}
                ${item.due ? ` · ${dueDateStr} at ${dueTime}` : ''}
              </div>
            </div>
          </div>
          <div class="todo-card-right">
            <span class="todo-due-tag ${due.cls}">${due.label}</span>
            ${!item.ungradedCount
              ? `<button class="todo-submit-btn"
                   onclick="event.stopPropagation();
                            openClassAndSubmit('${item.classId}','${item.assignId}',
                              '${(item.title || '').replace(/'/g, "\\'")}',
                              ${item.points || 100},'${item.type || 'assignment'}')">
                   SUBMIT
                 </button>`
              : `<button class="todo-submit-btn" style="background:var(--primary)"
                   onclick="event.stopPropagation();
                            openClassAndGrade('${item.classId}','${item.assignId}')">
                   GRADE
                 </button>`}
          </div>
        </div>`;
    });
  });

  list.innerHTML = html || '<div class="empty-state"><h3>All done! 🎉</h3></div>';
}


/* ============================================================
   ADMIN PANEL
   ============================================================ */

function switchAdminTab(tab) {
  ['dashboard', 'users', 'classes'].forEach(t => {
    document.getElementById('admin' + t.charAt(0).toUpperCase() + t.slice(1))?.classList.add('hidden');
    document.getElementById('adminTab' + t.charAt(0).toUpperCase() + t.slice(1))?.classList.remove('active');
  });
  document.getElementById('admin' + tab.charAt(0).toUpperCase() + tab.slice(1))?.classList.remove('hidden');
  document.getElementById('adminTab' + tab.charAt(0).toUpperCase() + tab.slice(1))?.classList.add('active');

  if (tab === 'dashboard') loadAdminDashboard();
  if (tab === 'users')     loadAdminUsers();
  if (tab === 'classes')   loadAdminClasses();
}

async function loadAdminDashboard() {
  try {
    const [usersSnap, classesSnap] = await Promise.all([
      db.collection('users').get(),
      db.collection('classes').get()
    ]);

    const students = usersSnap.docs.filter(d => d.data().role === 'student').length;
    const teachers = usersSnap.docs.filter(d => d.data().role === 'teacher').length;
    const admins   = usersSnap.docs.filter(d => d.data().role === 'admin').length;

    document.getElementById('adminStatsRow').innerHTML = `
      <div class="admin-stat"><div class="stat-number">${usersSnap.size}</div><div class="stat-label">Total Users</div></div>
      <div class="admin-stat"><div class="stat-number" style="color:var(--sage)">${students}</div><div class="stat-label">Students</div></div>
      <div class="admin-stat"><div class="stat-number" style="color:var(--primary)">${teachers}</div><div class="stat-label">Teachers</div></div>
      <div class="admin-stat"><div class="stat-number" style="color:var(--violet)">${classesSnap.size}</div><div class="stat-label">Classes</div></div>
      <div class="admin-stat"><div class="stat-number" style="color:var(--amber)">${admins}</div><div class="stat-label">Admins</div></div>`;

    document.getElementById('adminRecentUsers').innerHTML = usersSnap.docs.slice(-5).reverse().map(d => {
      const u        = d.data();
      const roleColor = u.role === 'teacher' ? 'var(--primary)' : u.role === 'admin' ? 'var(--violet)' : 'var(--sage)';
      return `
        <div class="person-item">
          <div class="person-avatar" style="background:${roleColor}">${(u.name || u.email || '?')[0].toUpperCase()}</div>
          <div style="flex:1">
            <div style="font-size:13px;font-weight:600">${u.name || '—'}</div>
            <div style="font-size:11px;color:var(--gray-400)">${u.email}</div>
          </div>
          <span class="badge ${u.role === 'teacher' ? 'badge-graded' : u.role === 'admin' ? 'badge-admin' : 'badge-submitted'}">${u.role}</span>
        </div>`;
    }).join('');

    document.getElementById('adminRecentClasses').innerHTML = classesSnap.docs.slice(-5).reverse().map(d => {
      const c     = d.data();
      const color = getClassColor(d.id);
      return `
        <div class="person-item">
          <div style="width:30px;height:30px;border-radius:8px;background:${color.accent};flex-shrink:0;
                      display:flex;align-items:center;justify-content:center;color:#fff;font-weight:800;font-size:13px">
            ${(c.name || '?')[0]}
          </div>
          <div style="flex:1">
            <div style="font-size:13px;font-weight:600">${c.name}</div>
            <div style="font-size:11px;color:var(--gray-400)">${c.teacherName || c.teacher} · ${(c.students || []).length} students</div>
          </div>
          <span style="font-family:'Fira Code',monospace;font-size:10.5px;color:var(--gray-500);
                       background:var(--gray-100);padding:2px 7px;border-radius:4px">${c.code}</span>
        </div>`;
    }).join('');
  } catch (error) {
    console.error('Error loading admin dashboard:', error);
    showGlobalNotif('Error loading dashboard: ' + error.message, 'error');
  }
}

async function loadAdminUsers() {
  try {
    const snap    = await db.collection('users').get();
    allAdminUsers = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderAdminUsersTable(allAdminUsers);

    const students = allAdminUsers.filter(u => u.role === 'student').length;
    const teachers = allAdminUsers.filter(u => u.role === 'teacher').length;

    document.getElementById('adminUserStats').innerHTML = `
      <div class="admin-stat"><div class="stat-number">${allAdminUsers.length}</div><div class="stat-label">Total Users</div></div>
      <div class="admin-stat"><div class="stat-number" style="color:var(--sage)">${students}</div><div class="stat-label">Students</div></div>
      <div class="admin-stat"><div class="stat-number" style="color:var(--primary)">${teachers}</div><div class="stat-label">Faculty</div></div>`;
  } catch (error) {
    console.error('Error loading admin users:', error);
    showGlobalNotif('Error loading users: ' + error.message, 'error');
  }
}

function renderAdminUsersTable(users) {
  document.getElementById('adminUsersBody').innerHTML = users.map(u => `
    <tr>
      <td>
        <div style="display:flex;align-items:center;gap:10px">
          <div class="person-avatar"
               style="background:${u.role === 'teacher' ? 'var(--primary)' : u.role === 'admin' ? 'var(--violet)' : 'var(--sage)'};
                      width:30px;height:30px;font-size:12px">
            ${(u.name || u.email || '?')[0].toUpperCase()}
          </div>
          <div>
            <div style="font-weight:600;font-size:13.5px">${u.name || '—'}</div>
            <div style="font-size:11px;color:var(--gray-400)">${u.email}</div>
          </div>
        </div>
      </td>
      <td>
        <span class="badge ${u.role === 'teacher' ? 'badge-graded' : u.role === 'admin' ? 'badge-admin' : 'badge-submitted'}">${u.role}</span>
      </td>
      <td>
        <span style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px">
          <span style="width:7px;height:7px;border-radius:50%;background:var(--sage);display:inline-block"></span>Active
        </span>
      </td>
      <td>
        <div style="display:flex;gap:8px">
          <select onchange="changeUserRole('${u.id}',this.value)"
                  class="form-select" style="width:auto;padding:4px 10px;font-size:12px">
            <option value="student" ${u.role === 'student' ? 'selected' : ''}>Student</option>
            <option value="teacher" ${u.role === 'teacher' ? 'selected' : ''}>Teacher</option>
            <option value="admin"   ${u.role === 'admin'   ? 'selected' : ''}>Admin</option>
          </select>
          <button onclick="adminDeleteUser('${u.id}','${(u.name || u.email).replace(/'/g, "\\'")}')"
                  class="btn-danger" style="padding:4px 10px;font-size:12px">Remove</button>
        </div>
      </td>
    </tr>`).join('');
}

function filterAdminUsers() {
  const q = document.getElementById('adminUserSearch').value.toLowerCase();
  renderAdminUsersTable(allAdminUsers.filter(u =>
    (u.name || '').toLowerCase().includes(q) ||
    (u.email || '').toLowerCase().includes(q)));
}

async function changeUserRole(uid, newRole) {
  try {
    await db.collection('users').doc(uid).update({ role: newRole });
    showGlobalNotif('User role updated!');
    loadAdminUsers();
  } catch (error) {
    console.error('Error changing user role:', error);
    showGlobalNotif('Error updating role: ' + error.message, 'error');
  }
}

async function adminDeleteUser(uid, name) {
  confirmDelete('Remove User', `Remove "${name}" from the system? This cannot be undone.`, async () => {
    try {
      await db.collection('users').doc(uid).delete();
      loadAdminUsers();
      showGlobalNotif('User removed.', 'info');
    } catch (error) {
      console.error('Error deleting user:', error);
      showGlobalNotif('Error removing user: ' + error.message, 'error');
    }
  });
}

async function loadAdminClasses() {
  try {
    const snap = await db.collection('classes').get();
    document.getElementById('adminClassesBody').innerHTML = snap.docs.map(doc => {
      const c     = doc.data();
      const color = getClassColor(doc.id);
      return `
        <tr>
          <td>
            <div style="display:flex;align-items:center;gap:10px">
              <div style="width:30px;height:30px;border-radius:7px;background:${color.accent};
                          display:flex;align-items:center;justify-content:center;
                          color:#fff;font-weight:800;font-size:13px">
                ${(c.name || '?')[0]}
              </div>
              <div>
                <div style="font-weight:600">${c.name}</div>
                ${c.section ? `<div style="font-size:11px;color:var(--gray-400)">${c.section}${c.subject ? ' · ' + c.subject : ''}</div>` : ''}
              </div>
            </div>
          </td>
          <td style="font-size:13.5px">${c.teacherName || c.teacher || '—'}</td>
          <td>
            <span style="font-family:'Fira Code',monospace;font-size:12px;
                         background:var(--gray-100);padding:3px 8px;border-radius:4px">${c.code}</span>
          </td>
          <td style="font-size:13.5px">${(c.students || []).length} students</td>
          <td>
            <button onclick="adminDeleteClass('${doc.id}','${(c.name || '').replace(/'/g, "\\'")}')"
                    class="btn-danger" style="padding:4px 10px;font-size:12px">🗑 Delete</button>
          </td>
        </tr>`;
    }).join('');
  } catch (error) {
    console.error('Error loading admin classes:', error);
    showGlobalNotif('Error loading classes: ' + error.message, 'error');
  }
}

async function adminDeleteClass(classId, className) {
  confirmDelete('Delete Class', `Force delete "${className}" and all its data?`, async () => {
    try {
      const assignSnap = await db.collection('classes').doc(classId).collection('assignments').get();
      for (const aDoc of assignSnap.docs) {
        const subsSnap = await db.collection('classes').doc(classId)
          .collection('assignments').doc(aDoc.id).collection('subs').get();
        for (const s of subsSnap.docs) await s.ref.delete();
        await aDoc.ref.delete();
      }
      const annSnap = await db.collection('classes').doc(classId).collection('announcements').get();
      for (const a of annSnap.docs) await a.ref.delete();
      await db.collection('classes').doc(classId).delete();
      loadAdminClasses();
      showGlobalNotif('Class deleted.', 'info');
    } catch (error) {
      console.error('Error deleting class:', error);
      showGlobalNotif('Error deleting class: ' + error.message, 'error');
    }
  });
}


/* ============================================================
   MODAL HELPERS
   ============================================================ */

function openModal(id)  { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

document.querySelectorAll('.modal-overlay').forEach(overlay => {
  overlay.addEventListener('click', e => {
    if (e.target === overlay) overlay.classList.add('hidden');
  });
});


