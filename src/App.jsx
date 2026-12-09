import React, { useState, useMemo, useEffect, useRef } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Cell, AreaChart, Area, ReferenceLine, ComposedChart, Line, ReferenceArea } from 'recharts';
import {
  TrendingUp, Users, Wallet, Plus, Check, X, Trash2, Pencil,
  History as HistoryIcon, Zap, HeartPulse,
  Receipt, ArrowDownLeft, ArrowUpRight, Home, Calendar, Coins, LogOut, Flame,
  PiggyBank, CheckSquare, MessageSquare, Archive, GripVertical, LineChart, RefreshCw, Bitcoin, CalendarClock, Building2, Settings, UserRound, ArrowLeft, ChevronRight, ChevronDown, Eye, EyeOff, KeyRound, Mail, ShieldCheck
} from 'lucide-react';
import { supabase } from './supabase';
import * as AV from './assurancevie';
import { REALESTATE_DEFAULTS, isRealEstate, isMoneyAccount, realEstateStats } from './realestate';
import {
  zoneFor, marketOrCache, syncCycle, pockets, sellTiers, nextThresholds,
  newPlan, updatePlan, keptStats, migratePlan, derivePlan, ordersStats, addOrder, updateOrder, removeOrder, verdict, bare, orderFee, currentAdvice, categorize, monthHistory, dcaStreak, dipBonus,
} from './btcplan';
import * as DP from './dcaplan.js';
import { bankBalance, isBank, nextTransfer, receivedDate } from './bankbalance.js';
import { Reorder, useDragControls, AnimatePresence, motion, MotionConfig } from 'framer-motion';
const MotionDiv = motion.div;

// --- APPARENCE : 'dark' (défaut), 'light' (pastel) ou 'auto' (suit le téléphone) ---
// Préférence d'affichage propre à l'appareil (localStorage), jamais envoyée en base.
const THEME_KEY = 'nexus-theme';
const readTheme = () => { try { return localStorage.getItem(THEME_KEY) || 'dark'; } catch { return 'dark'; } };
const resolveTheme = (t) => (t === 'auto' ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : t);
const applyTheme = (t) => {
  const r = resolveTheme(t);
  document.documentElement.dataset.theme = r;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', r === 'light' ? '#f6f3ee' : '#020202');
  return r;
};

// --- MONTANT QUI CHANGE : fondu + léger flou en 150 ms, seulement quand la valeur change ---
const Swap = ({ v, children }) => {
  const [prev, setPrev] = useState(v);
  const [n, setN] = useState(0);
  if (prev !== v) { setPrev(v); setN(n + 1); }
  return <span key={n} className={n ? 'num-swap' : undefined}>{children}</span>;
};

// --- CONTEXTE POUR LES CONTRÔLES DE DRAG ---
const DragContext = React.createContext();

const DraggableItem = ({ children, value }) => {
  const dragControls = useDragControls();
  return (
    <DragContext.Provider value={dragControls}>
      <Reorder.Item
        value={value}
        dragControls={dragControls}
        dragListener={false}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.18, ease: 'easeOut' } }}
        exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.16, ease: 'easeOut' } }}
        whileDrag={{ scale: 1.02, zIndex: 100, filter: 'drop-shadow(0 18px 22px rgba(0,0,0,0.6))' }}
        className="relative"
      >
        {children}
      </Reorder.Item>
    </DragContext.Provider>
  );
};

const DragHandle = ({ className }) => {
  const dragControls = React.useContext(DragContext);
  // Anti-déplacement accidentel : le drag ne démarre qu'après un appui maintenu
  // (~220 ms) sans bouger. Un geste de scroll qui commence sur la poignée est
  // détecté (mouvement > 8 px avant l'échéance) et annule l'armement.
  const holdTimer = React.useRef(null);
  const startPos = React.useRef(null);
  const cancelHold = () => { if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null; } };
  return (
    <div
      onPointerDown={(e) => {
        startPos.current = { x: e.clientX, y: e.clientY };
        cancelHold();
        holdTimer.current = setTimeout(() => {
          holdTimer.current = null;
          if (navigator.vibrate) navigator.vibrate(10);
          dragControls.start(e);
        }, 220);
      }}
      onPointerMove={(e) => {
        if (holdTimer.current && startPos.current
          && Math.hypot(e.clientX - startPos.current.x, e.clientY - startPos.current.y) > 8) cancelHold();
      }}
      onPointerUp={cancelHold}
      onPointerCancel={cancelHold}
      onPointerLeave={cancelHold}
      style={{ touchAction: 'none' }}
      className={`cursor-grab active:cursor-grabbing p-4 -mr-4 flex items-center justify-center z-20 ${className}`}
    >
      <GripVertical size={24} className="text-zinc-500 hover:text-white transition-colors" />
    </div>
  );
};

// Ligne « Crypto » de la page Épargne : sentinelle stable (référence unique) qui
// représente le bloc crypto dans la liste réordonnable. Sa position dans la liste
// est encodée par la place des items kind:'crypto' dans savings_accounts.
const CRYPTO_ROW = { id: 'crypto-row' };

// Supports détenus dans le PEA : code Boursorama + ISIN. Fonds du Plan d'Épargne
// BoursoBank (page OPCVM, table extensible aux 6 autres : Europe, France, Luxe,
// Santé, Tech, Climat) et trackers/ETF cotés (page trackers, code « 1r… »).
const BOURSO_FUNDS = [
  { id: '0P0001US9F', name: 'Bourso Monde', isin: 'FR001400RWK6' },
  { id: '0P0001US9I', name: 'Bourso US', isin: 'FR001400RWL4' },
  { id: '1rTGPEA', name: 'Amundi PEA Global ACWI', isin: 'FR0014017NX3', ticker: 'GPEA' },
];
const fundName = (id) => BOURSO_FUNDS.find(f => f.id === id)?.name || id;

// Cryptos suivies : nom → ticker Coinbase (paire EUR). ASI = FET sur Coinbase.
const CRYPTOS = [
  { sym: 'BTC', name: 'Bitcoin' },
  { sym: 'ADA', name: 'Cardano' },
  { sym: 'FET', name: 'ASI (Fetch.ai)' },
  { sym: 'ONDO', name: 'Ondo' },
  { sym: 'DOT', name: 'Polkadot' },
  { sym: 'ICP', name: 'Internet Computer' },
  { sym: 'JASMY', name: 'Jasmy' },
  { sym: 'ENJ', name: 'Enjin Coin' },
  { sym: 'ATOM', name: 'Cosmos' },
  { sym: 'IMX', name: 'Immutable' },
  { sym: 'GRT', name: 'The Graph' },
];
const cryptoName = (sym) => CRYPTOS.find(c => c.sym === sym)?.name || sym;

// Échéances d'une provision annuelle, normalisées en liste `[{ id, date, amount }]`.
// Rétrocompatible : les provisions armées avant le multi-échéances portent encore
// `dueDate`/`dueAmount` scalaires, relus ici comme une liste à une seule ligne.
const dueList = (e) => {
  if (Array.isArray(e.dueSchedule)) return e.dueSchedule.filter(d => d && d.date);
  if (e.dueDate) return [{ id: e.id, date: e.dueDate, amount: Number(e.dueAmount ?? e.amount) || 0 }];
  return [];
};
const dueTotal = (e) => dueList(e).reduce((s, d) => s + (Number(d.amount) || 0), 0);

// Date du jour au format ISO (YYYY-MM-DD), en heure locale.
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayISO = () => isoOf(new Date());

// Onglets : ordre de navigation (et du swipe), nom affiché, icône et couleur de la page.
const TABS = [
  { id: 'dashboard', label: 'Dashboard', Icon: TrendingUp, color: '#34d399', light: '#4f9e82' },
  { id: 'expenses', label: 'Charges communes', Icon: Users, color: '#f9a8d4', light: '#c47a9f' },
  { id: 'personal', label: 'Mes charges perso', Icon: CheckSquare, color: '#f43f5e', light: '#c65d70' },
  { id: 'savings', label: 'Épargne', Icon: PiggyBank, color: '#06b6d4', light: '#4a95a6' },
  { id: 'crypto', label: 'Crypto', Icon: Bitcoin, color: '#fb923c', light: '#c8814f' },
  { id: 'bourse', label: 'Bourse', Icon: LineChart, color: '#a3e635', light: '#6f9a2e' },
  { id: 'realestate', label: 'Immobilier', Icon: Building2, color: '#a78bfa', light: '#8070bd' },
];
// Journal des flux : page hors barre d'onglets, ouverte depuis le tiroir « Mon profil ».
const JOURNAL_PAGE = { id: 'history', label: 'Journal', Icon: HistoryIcon, color: '#e2e8f0', light: '#6b7686' };

// Titre et bouton des modales génériques : une dépense ne doit pas ressembler à une recette.
const MODAL_TITLES = {
  exceptional: 'Dépense', reimbursement: 'Recette', pending: 'Avance',
  repay_partial: 'Remboursement', repay_savings_advance: 'Remboursement épargne',
  expense: 'Charge commune', edit_history: "Modifier l'écriture", profile: 'Mon profil',
  btc_plan: 'Plan Bitcoin', btc_order: 'Ordre Bitcoin', dca_plan: 'DCA Bourse', dca_order: 'Ordre Bourse', bank: 'Compte joint',
  av_setup: 'Assurance vie', av_op: 'Assurance vie',
};
// Pastille de zone du Plan Bitcoin.
const BTC_ZONE_LABEL = { fond: 'Fond', profondes: 'Soldes profondes', soldes: 'Soldes', normal: 'Normal', cher: 'Cher', euphorie: 'Euphorie' };
const BTC_ZONE_STYLE = {
  fond: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  profondes: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  soldes: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  normal: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  cher: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  euphorie: 'bg-red-500/15 text-red-300 border-red-500/30',
};
const eurFmt = (n) => `${Math.round(Number(n) || 0).toLocaleString('fr-FR')} €`;
const btcFmt = (n) => (Number(n) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 6 });
const MODAL_CTA = {
  exceptional: ['Enregistrer la dépense', 'bg-red-500'],
  reimbursement: ['Enregistrer la recette', 'bg-emerald-600'],
  pending: ["Enregistrer l'avance", 'bg-amber-600'],
  repay_partial: ['Enregistrer le remboursement', 'bg-emerald-600'],
  repay_savings_advance: ['Enregistrer le remboursement', 'bg-emerald-600'],
  expense: ['Enregistrer la charge', 'bg-emerald-600'],
  edit_history: ['Enregistrer', 'bg-emerald-600'],
  create_savings_account: ['Créer le compte', 'bg-emerald-600'],
  create_personal_expense: ['Enregistrer', 'bg-emerald-600'],
  bank: ['Partir de ce solde', 'bg-emerald-600'],
};

// Montant saisi au clavier : accepte « 84,90 », « 84.90 », « 1 380 » et les nombres déjà typés.
const toNum = (v) => parseFloat(String(v ?? '').replace(/[\s\u00a0\u202f\u20ac]/g, '').replace(',', '.'));
// Jour de prélèvement saisi (1 à 31), sinon null (= le 1er du mois).
const dayOf = (v) => { const d = parseInt(v, 10); return d >= 1 && d <= 31 ? d : null; };

// Annulation d'une suppression : remet dans `cur` les éléments que l'action avait retirés
// (à leur place d'origine) et enlève ceux qu'elle avait ajoutés, sans toucher aux autres
// modifications faites entre-temps. `before` / `next` = la liste avant et après l'action.
const restoreList = (before, next, cur) => {
  const beforeIds = new Set(before.map(x => x.id));
  const nextIds = new Set(next.map(x => x.id));
  const added = new Set(next.filter(x => !beforeIds.has(x.id)).map(x => x.id));
  const out = cur.filter(x => !added.has(x.id));
  before.forEach((item, i) => {
    if (nextIds.has(item.id) || out.some(x => x.id === item.id)) return;
    let pos = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex(x => x.id === before[j].id);
      if (k !== -1) { pos = k + 1; break; }
    }
    out.splice(pos, 0, item);
  });
  return out;
};

// Date réelle d'un flux (dépense / recette), qui sert à le placer sur le bon mois
// du graphe. Les flux enregistrés avant la datation n'ont pas de `paidOn` : on
// retombe sur leur `id`, qui est un `Date.now()` de création. Sans repli
// exploitable → null : le flux est alors appliqué sur tout le graphe, comme avant.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MIN_TS = Date.UTC(2020, 0, 1), MAX_TS = Date.UTC(2100, 0, 1);
const flowOn = (x) => {
  if (typeof x.paidOn === 'string' && ISO_DAY.test(x.paidOn)) return new Date(`${x.paidOn}T12:00:00`);
  const n = Number(x.id);
  if (Number.isFinite(n) && n > MIN_TS && n < MAX_TS) return new Date(n);
  return null;
};

// Tooltip du graphe de projection : solde restant + éventuelle échéance datée du mois.
const ProjectionTooltip = ({ active, payload, label }) => {
  if (!active || !payload || !payload.length) return null;
  const d = payload[0].payload;
  return (
    <div className="bg-zinc-950 border border-white/10 rounded-tile px-4 py-2.5 shadow-2xl">
      <p className="text-[11px] font-semibold uppercase text-zinc-500 mb-1">{label}</p>
      <p className="text-sm font-black text-emerald-400">{Number(d.solde).toLocaleString()}€<span className="text-[11px] text-zinc-500 ml-1.5 uppercase">Solde</span></p>
      {d.due > 0 && (
        <p className="text-sm font-black text-rose-400 mt-0.5">-{Number(d.due).toLocaleString()}€<span className="text-[11px] text-zinc-500 ml-1.5 uppercase">{d.dueLabel}</span></p>
      )}
    </div>
  );
};

// Tooltips des graphes Immobilier.
// « Mensualités » : répartition d'une année entre capital (à vous), intérêts et assurance.
const RealEstateYearTooltip = ({ active, payload }) => {
  if (!active || !payload || !payload.length) return null;
  const d = payload[0].payload;
  const total = d.capital + d.interest + d.insurance;
  return (
    <div className="bg-zinc-950 border border-white/10 rounded-tile px-4 py-2.5 shadow-2xl">
      <p className="text-[11px] font-semibold uppercase text-zinc-500 mb-1">{d.year} · {total.toLocaleString()}€</p>
      <p className="text-sm font-black text-violet-300">{d.capital.toLocaleString()}€<span className="text-[11px] text-zinc-500 ml-1.5 uppercase">Capital · {total ? Math.round((d.capital / total) * 100) : 0}% à vous</span></p>
      <p className="text-sm font-black text-rose-400 mt-0.5">{d.interest.toLocaleString()}€<span className="text-[11px] text-zinc-500 ml-1.5 uppercase">Intérêts</span></p>
      <p className="text-sm font-black text-zinc-400 mt-0.5">{d.insurance.toLocaleString()}€<span className="text-[11px] text-zinc-500 ml-1.5 uppercase">Assurance</span></p>
    </div>
  );
};

// « Propriété » : part du bien à vous (valeur − CRD) face à la part de la banque.
const RealEstateOwnTooltip = ({ active, payload }) => {
  if (!active || !payload || !payload.length) return null;
  const d = payload[0].payload;
  return (
    <div className="bg-zinc-950 border border-white/10 rounded-tile px-4 py-2.5 shadow-2xl">
      <p className="text-[11px] font-semibold uppercase text-zinc-500 mb-1">{d.date ? d.date.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' }) : `#${d.n}`} · {d.value ? Math.round((d.owned / d.value) * 100) : 0}% à vous</p>
      <p className="text-sm font-black text-violet-300">{Number(d.owned).toLocaleString()}€<span className="text-[11px] text-zinc-500 ml-1.5 uppercase">À vous</span></p>
      <p className="text-sm font-black text-zinc-400 mt-0.5">{Number(d.crd).toLocaleString()}€<span className="text-[11px] text-zinc-500 ml-1.5 uppercase">À la banque</span></p>
      <p className="text-sm font-black text-emerald-400 mt-0.5">{Number(d.net).toLocaleString()}€<span className="text-[11px] text-zinc-500 ml-1.5 uppercase">Actif net (vente)</span></p>
    </div>
  );
};

export default function NexusUltimateCloud() {
  // --- AUTH STATE ---
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authMode, setAuthMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState(null);
  const [authInfo, setAuthInfo] = useState(null);     // message neutre (lien envoyé…) sur l'écran de connexion
  const [profileMsg, setProfileMsg] = useState(null); // { where: 'pw' | 'email', ok, text } dans le tiroir Profil
  const [profileBusy, setProfileBusy] = useState(null);
  const [showPw, setShowPw] = useState(false);
  const [profileView, setProfileView] = useState(''); // sous-page du tiroir profil : '' | 'pw' | 'email'
  const [theme, setThemeState] = useState(readTheme);       // choix : 'dark' | 'light' | 'auto'
  const [resolved, setResolved] = useState(() => resolveTheme(readTheme())); // ce qui est affiché
  const isLight = resolved === 'light';
  const setTheme = (t) => { try { localStorage.setItem(THEME_KEY, t); } catch { /* navigation privée */ } setThemeState(t); };
  useEffect(() => {
    setResolved(applyTheme(theme));
    if (theme !== 'auto' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => setResolved(applyTheme('auto'));
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [theme]);
  const tabColor = (t) => (isLight ? t.light : t.color);

  // --- DATA STATE (MAIN) ---
  const [fixedExpenses, setFixedExpenses] = useState([]);
  const [annualExpenses, setAnnualExpenses] = useState([]);
  const [pending, setPending] = useState([]);
  const [history, setHistory] = useState([]);
  const [reimbursements, setReimbursements] = useState([]);
  const [exceptionalPaid, setExceptionalPaid] = useState([]);

  // --- DATA STATE (MODULES INDÉPENDANTS) ---
  const [savingsAccounts, setSavingsAccounts] = useState([]);
  const [savingsPending, setSavingsPending] = useState([]);
  const [personalExpenses, setPersonalExpenses] = useState([]);

  // --- UI STATE ---
  const [activeTab, setActiveTab] = useState('dashboard');
  const [journalFrom, setJournalFrom] = useState('dashboard'); // onglet d'où l'on a ouvert le Journal (bouton retour)
  const [modal, setModal] = useState({ open: false, type: '', data: null });
  const [form, setForm] = useState({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' });
  const [showArchives, setShowArchives] = useState(false);
  const [touchStart, setTouchStart] = useState(null);
  const [tabDir, setTabDir] = useState(0);          // sens du dernier changement d'onglet (transition)
  const [saveError, setSaveError] = useState(false);
  const [saveStatus, setSaveStatus] = useState('idle'); // 'idle' | 'saved' : confirmation discrète après chaque sauvegarde
  const [loadError, setLoadError] = useState(false);   // le chargement a échoué : écran « Réessayer », aucune sauvegarde
  const [loadedFor, setLoadedFor] = useState(null);    // id de l'utilisateur dont les données sont chargées avec succès
  const [undo, setUndo] = useState(null);              // { label, changes } : dernière suppression annulable 5 s
  // Erreur de saisie, rattachée à la modale ouverte : elle disparaît d'elle-même à la
  // prochaine ouverture (setModal crée toujours un nouvel objet).
  const [formErrorState, setFormErrorState] = useState({ msg: '', modal: null });
  const formError = formErrorState.modal === modal ? formErrorState.msg : '';
  const setFormError = (msg) => setFormErrorState({ msg, modal });
  const loadedRef = useRef(null);   // même info que loadedFor, lisible dans les callbacks d'auth
  const fetchingRef = useRef(null); // évite deux chargements simultanés du même compte
  const dirtyRef = useRef(false);   // une modification attend d'être sauvegardée
  const undoTimer = useRef(null);
  const savedTimer = useRef(null);
  const [vlMap, setVlMap] = useState({});          // { symbol: { vl, at } } — VL live
  const [vlLoading, setVlLoading] = useState(false);
  const [portfolioDraft, setPortfolioDraft] = useState({}); // { fundId: "parts" } dans la modale
  const [cryptoPrices, setCryptoPrices] = useState({}); // { sym: { price, at } } — cours EUR live
  const [cryptoLoading, setCryptoLoading] = useState(false);
  const [cryptoDraft, setCryptoDraft] = useState({});   // { sym, qty } dans la modale
  const [btcMarket, setBtcMarket] = useState(null);     // Plan Bitcoin : { price, ma (300 j), mayer, ath, athAt, history } live
  const [dueDraft, setDueDraft] = useState([]);         // [{ id, date, amount }] dans la modale Échéances

  // --- Tiroir de saisie : on ne perd jamais une saisie en le fermant ---
  // Photo des brouillons à l'ouverture (même patron que formErrorState : liée à l'objet modal).
  const draftKey = () => JSON.stringify([form, dueDraft, portfolioDraft, cryptoDraft]);
  const [draftSnap, setDraftSnap] = useState({ modal: null, key: '' });
  if (modal.open && draftSnap.modal !== modal) setDraftSnap({ modal, key: draftKey() });
  const sheetDrag = useDragControls();
  const sheetWrap = useRef(null);
  const resetModal = () => {
    setModal({ open: false, type: '', data: null });
    setDueDraft([]);
    setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' });
  };
  // Fermeture demandée (poignée, croix, fond, Échap) : confirmation si la saisie a changé.
  const requestClose = () => {
    const changed = draftSnap.modal === modal && draftSnap.key !== draftKey();
    if (changed && !window.confirm('Abandonner la saisie en cours ?')) return;
    resetModal();
  };
  // Échap ferme le tiroir (réabonné à chaque rendu pour lire la saisie à jour).
  useEffect(() => {
    if (!modal.open) return;
    const onKey = (e) => { if (e.key === 'Escape') requestClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  // App en arrière-plan : le néon arrête de tourner (rien à voir, autant épargner la batterie).
  useEffect(() => {
    const sync = () => document.documentElement.classList.toggle('app-hidden', document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  // Clavier iOS : le tiroir remonte au-dessus du clavier ; la page derrière ne défile plus.
  useEffect(() => {
    if (!modal.open) return;
    const vv = window.visualViewport;
    const fit = () => {
      const el = sheetWrap.current;
      if (!el || !vv) return;
      el.style.setProperty('--kb', `${Math.max(0, window.innerHeight - vv.height - vv.offsetTop)}px`);
    };
    fit();
    vv?.addEventListener('resize', fit);
    vv?.addEventListener('scroll', fit);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      vv?.removeEventListener('resize', fit);
      vv?.removeEventListener('scroll', fit);
      document.body.style.overflow = prev;
    };
  }, [modal.open]);
  const [reView, setReView] = useState('years');       // graphe Immobilier : 'years' (mensualités) | 'own' (propriété)
  const [reGrowth, setReGrowth] = useState(0);         // revalorisation annuelle simulée (%), non enregistrée
  const [projYear, setProjYear] = useState(() => new Date().getFullYear()); // graphe dashboard : année affichée, non enregistrée
  const [reYear, setReYear] = useState(2030);          // année choisie sur la mini-courbe d'actif net, non enregistrée

  const tabs = TABS.map(t => t.id);

  // Changement d'onglet : on retient le sens (+1 vers la droite, −1 vers la gauche)
  // pour que la page arrive du côté où l'on va.
  const goTab = (next) => {
    if (next === activeTab) return;
    setTabDir(tabs.indexOf(next) > tabs.indexOf(activeTab) ? 1 : -1);
    if (next === 'history') setJournalFrom(activeTab);
    setActiveTab(next);
  };
  const pageStyle = { '--dx': `${tabDir * 16}px` };
  const tabIndex = tabs.indexOf(activeTab); // −1 sur le Journal (hors barre)
  const page = TABS[tabIndex] || JOURNAL_PAGE;

  const handleTouchStart = (e) => {
    // Un geste qui démarre sur un curseur (ou une zone marquée data-no-swipe) le fait
    // glisser : il ne doit pas être pris pour un swipe de changement d'onglet.
    if (e.target.closest?.('input[type="range"], [data-no-swipe]')) { setTouchStart(null); return; }
    setTouchStart({ x: e.targetTouches[0].clientX, y: e.targetTouches[0].clientY, t: e.timeStamp });
  };

  const handleTouchEnd = (e) => {
    if (!touchStart) return;
    const touchEndX = e.changedTouches[0].clientX;
    const touchEndY = e.changedTouches[0].clientY;

    const diffX = touchStart.x - touchEndX;
    const diffY = touchStart.y - touchEndY;
    const currentIndex = tabs.indexOf(activeTab);
    if (currentIndex < 0) { setTouchStart(null); return; }
    // Un geste vif suffit : au-delà de 0,11 px/ms on change d'onglet même sous 50 px.
    const fast = Math.abs(diffX) >= 20 && Math.abs(diffX) / Math.max(1, e.timeStamp - touchStart.t) > 0.11;

    if (Math.abs(diffX) > Math.abs(diffY) && (Math.abs(diffX) > 50 || fast)) {
      if (diffX > 0 && currentIndex < tabs.length - 1) goTab(tabs[currentIndex + 1]);
      if (diffX < 0 && currentIndex > 0) goTab(tabs[currentIndex - 1]);
    }
    setTouchStart(null);
  };

  // --- 1. INITIALISATION CLOUD ---
  const clearAllStates = () => {
    setFixedExpenses([]);
    setAnnualExpenses([]);
    setPending([]);
    setHistory([]);
    setReimbursements([]);
    setExceptionalPaid([]);
    setSavingsAccounts([]);
    setSavingsPending([]);
    setPersonalExpenses([]);
  };

  // Chargement des données. Règle de sécurité : tant qu'un chargement n'a pas RÉUSSI,
  // `loadedFor` reste vide et aucune sauvegarde ne part (cf. auto-save). Sans ça, un
  // réseau qui échoue laissait des listes vides à l'écran… que l'auto-save écrivait
  // ensuite par-dessus les vraies données.
  const fetchData = async (userId) => {
    if (fetchingRef.current === userId) return;
    fetchingRef.current = userId;
    loadedRef.current = null;
    setLoadedFor(null);
    setLoadError(false);
    setLoading(true);
    clearAllStates(); // Reset avant de charger le nouveau compte
    const fail = () => { fetchingRef.current = null; setLoadError(true); setLoading(false); };
    let data, error;
    try {
      ({ data, error } = await supabase.from('nexus_data').select('*').eq('user_id', userId).maybeSingle());
    } catch {
      return fail(); // coupure réseau qui lève une exception au lieu de renvoyer `error`
    }
    if (error) return fail();

    if (data) {
      setFixedExpenses(data.fixed_expenses || []);
      setAnnualExpenses(data.annual_expenses || []);
      setPending(data.pending || []);
      setHistory(data.history || []);
      setReimbursements(data.reimbursements || []);
      setExceptionalPaid(data.exceptional_paid || []);
      setSavingsAccounts(data.savings_accounts || []);
      setSavingsPending(data.savings_pending || []);
      setPersonalExpenses(data.personal_expenses || []);
    } else {
      // Aucune ligne (et aucune erreur) : compte neuf, on crée une ligne vide.
      const defaults = {
        user_id: userId,
        fixed_expenses: [], annual_expenses: [], pending: [], history: [], reimbursements: [], exceptional_paid: [],
        savings_accounts: [], savings_pending: [], personal_expenses: []
      };
      let insertError;
      try { ({ error: insertError } = await supabase.from('nexus_data').insert(defaults)); }
      catch { return fail(); }
      if (insertError) return fail();
    }
    fetchingRef.current = null;
    loadedRef.current = userId;
    setLoadedFor(userId);
    setLoading(false);
  };

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      if (session) fetchData(session.user.id);
      else setLoading(false);
    });

    // On ne recharge que si le compte change : un simple rafraîchissement du jeton
    // (TOKEN_REFRESHED) rechargeait tout et écrasait une saisie pas encore sauvegardée.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Retour par le lien « Mot de passe oublié » : on ouvre directement le choix du nouveau mot de passe.
      if (event === 'PASSWORD_RECOVERY') {
        setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '', pw1: '', pw2: '', newEmail: '' });
        setProfileMsg(null);
        setModal({ open: true, type: 'profile', data: { recovery: true } });
      }
      setSession(session);
      if (session) { if (session.user.id !== loadedRef.current) fetchData(session.user.id); }
      else { loadedRef.current = null; setLoadedFor(null); setLoading(false); }
    });

    return () => subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveData = async () => {
    if (!session || loadedRef.current !== session.user.id) return false;
    const updates = {
      fixed_expenses: fixedExpenses,
      annual_expenses: annualExpenses,
      pending: pending,
      history: history,
      reimbursements: reimbursements,
      exceptional_paid: exceptionalPaid,
      // Sauvegarde des modules
      savings_accounts: savingsAccounts,
      savings_pending: savingsPending,
      personal_expenses: personalExpenses
    };
    const { error } = await supabase.from('nexus_data').upsert({ user_id: session.user.id, ...updates });
    setSaveError(!!error);
    if (error) return false;
    dirtyRef.current = false;
    setSaveStatus('saved');
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaveStatus('idle'), 1500);
    return true;
  };
  // Référence toujours à jour vers saveData, pour les écouteurs posés une seule fois.
  const saveRef = useRef(saveData);
  useEffect(() => { saveRef.current = saveData; });

  // Sauvegarde auto avec anti-rebond : les modifications rapprochées (ex. saisie clavier)
  // sont regroupées en une seule écriture, 800 ms après la dernière modification.
  // Jamais avant un chargement réussi (`loadedFor`).
  useEffect(() => {
    if (loading || !session || loadedFor !== session.user.id) return;
    dirtyRef.current = true;
    const timer = setTimeout(() => { saveData(); }, 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixedExpenses, annualExpenses, pending, history, reimbursements, exceptionalPaid, savingsAccounts, savingsPending, personalExpenses, loadedFor]);

  // L'app passe en arrière-plan (téléphone verrouillé, autre app) : on sauvegarde tout
  // de suite ce qui attend, sans attendre l'anti-rebond qui pourrait ne jamais partir.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden' && dirtyRef.current) saveRef.current(); };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []);

  // Échéances échues : quand le jour d'un prélèvement armé sur une provision annuelle
  // est atteint, cette échéance devient une vraie Dépense (Cash Dispo + Journal), puis
  // elle est retirée de la liste — les échéances suivantes (paiement en plusieurs fois)
  // restent armées. La provision, elle, reste en place et continue de cumuler.
  // Le retrait rend l'opération non rejouable (pas de double débit).
  useEffect(() => {
    if (loading || !session || loadedFor !== session.user.id) return;
    const now = new Date();
    const isDue = (d) => {
      const t = new Date(`${d.date}T23:59:59`);
      return !isNaN(t) && t <= now;
    };

    const stamped = [];
    let touched = false;
    annualExpenses.forEach(e => {
      dueList(e).forEach(d => {
        if (!isDue(d)) return;
        touched = true;
        stamped.push({
          id: Date.now() + stamped.length,
          // Plusieurs échéances : on numérote pour distinguer les lignes du Journal.
          label: dueList(e).length > 1 ? `${e.name} (${stamped.length + 1}/${dueList(e).length})` : e.name,
          amount: Math.round(Number(d.amount) || 0),
          // `on` = jour réel du prélèvement : c'est lui qui place la dépense sur le
          // bon mois du graphe, même quand l'échéance est saisie après coup.
          on: d.date,
          date: new Date(d.date).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })
        });
      });
    });
    if (!touched) return;

    setExceptionalPaid(prev => [...stamped.map(({ id, label, amount, on }) => ({ id, label, amount, paidOn: on })), ...prev]);
    setHistory(prev => [...stamped.map(({ id, label, amount, date }) => ({ id, label, amount, date, type: 'payment' })), ...prev]);
    setAnnualExpenses(prev => prev.map(e => {
      const rest = dueList(e).filter(d => !isDue(d));
      if (rest.length === dueList(e).length) return e;
      return { ...e, dueSchedule: rest, dueDate: null, dueAmount: null };
    }));
  }, [annualExpenses, loading, session, loadedFor]);

  // --- 2. AUTHENTIFICATION ---
  const handleAuth = async (e) => {
    e.preventDefault();
    setLoading(true); setAuthError(null);
    let result;
    if (authMode === 'signup') result = await supabase.auth.signUp({ email, password });
    else result = await supabase.auth.signInWithPassword({ email, password });

    if (result.error) {
      if (result.error.status === 429) setAuthError("Limite Supabase atteinte. Attendez un peu ou désactivez la confirmation d'email dans le dashboard.");
      else setAuthError(result.error.message);
    }
    else if (authMode === 'signup') setAuthError("Vérifiez vos emails pour confirmer !");
    setLoading(false);
  };

  // --- PROFIL ---
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const authMessage = (err) => {
    const m = err?.message || '';
    if (err?.status === 429) return 'Trop de tentatives. Réessaie dans quelques minutes.';
    if (/different from the old/i.test(m)) return "C'est déjà ton mot de passe actuel.";
    if (/weak|at least|characters/i.test(m)) return 'Mot de passe trop faible : 8 caractères minimum, avec des lettres et des chiffres.';
    if (/reauth|recent/i.test(m)) return 'Par sécurité, déconnecte-toi, reconnecte-toi, puis réessaie.';
    if (/already.*registered|already been registered|exists/i.test(m)) return 'Cette adresse est déjà utilisée par un autre compte.';
    return m || 'Une erreur est survenue. Réessaie.';
  };
  const openProfile = () => {
    setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '', pw1: '', pw2: '', newEmail: '' });
    setProfileMsg(null);
    setShowPw(false);
    setProfileView('');
    setModal({ open: true, type: 'profile', data: null });
  };
  const handlePasswordChange = async (e) => {
    e.preventDefault();
    const pw1 = form.pw1 || '', pw2 = form.pw2 || '';
    if (pw1.length < 8) { setProfileMsg({ where: 'pw', ok: false, text: '8 caractères minimum.' }); return; }
    if (pw1 !== pw2) { setProfileMsg({ where: 'pw', ok: false, text: 'Les deux mots de passe ne sont pas identiques.' }); return; }
    setProfileBusy('pw');
    const { error } = await supabase.auth.updateUser({ password: pw1 });
    setProfileBusy(null);
    if (error) { setProfileMsg({ where: 'pw', ok: false, text: authMessage(error) }); return; }
    setForm(f => ({ ...f, pw1: '', pw2: '' }));
    setShowPw(false);
    setProfileMsg({ where: 'pw', ok: true, text: 'Mot de passe changé. Utilise-le à ta prochaine connexion.' });
  };
  const handleEmailChange = async (e) => {
    e.preventDefault();
    const next = (form.newEmail || '').trim();
    if (!EMAIL_RE.test(next)) { setProfileMsg({ where: 'email', ok: false, text: 'Adresse e-mail invalide.' }); return; }
    if (next.toLowerCase() === (session?.user?.email || '').toLowerCase()) { setProfileMsg({ where: 'email', ok: false, text: "C'est déjà ton adresse actuelle." }); return; }
    setProfileBusy('email');
    const { error } = await supabase.auth.updateUser({ email: next }, { emailRedirectTo: window.location.origin });
    setProfileBusy(null);
    if (error) { setProfileMsg({ where: 'email', ok: false, text: authMessage(error) }); return; }
    setForm(f => ({ ...f, newEmail: '' }));
    setProfileMsg({ where: 'email', ok: true, text: `Lien de confirmation envoyé à ${next}. L'adresse change quand tu cliques dessus ; d'ici là, connecte-toi avec l'ancienne.` });
  };
  const handleForgot = async () => {
    setAuthError(null); setAuthInfo(null);
    if (!EMAIL_RE.test(email.trim())) { setAuthError('Saisis ton e-mail ci-dessus, puis touche « Mot de passe oublié ? ».'); return; }
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });
    if (error) setAuthError(authMessage(error));
    else setAuthInfo("Si un compte existe pour cette adresse, un lien pour choisir un nouveau mot de passe vient d'être envoyé.");
  };

  const handleLogout = async () => {
    // La dernière saisie part avant la déconnexion. Si la sauvegarde échoue, on reste
    // connecté : le bandeau rouge propose de réessayer, rien n'est perdu.
    if (dirtyRef.current && !(await saveData())) return;
    if (!window.confirm('Se déconnecter ?')) return;
    setModal({ open: false, type: '', data: null });
    clearTimeout(undoTimer.current);
    setUndo(null);
    loadedRef.current = null;
    setLoadedFor(null);
    await supabase.auth.signOut();
    clearAllStates();
  };

  // --- ANNULER (5 s) ---
  // Toute suppression ou absorption passe par `commitWithUndo` : elle s'applique tout de
  // suite, et « Annuler » remet exactement les éléments touchés (restoreList), donc les
  // totaux reviennent à l'identique. Aucune formule de calcul n'est concernée.
  const lists = {
    fixedExpenses: [fixedExpenses, setFixedExpenses],
    annualExpenses: [annualExpenses, setAnnualExpenses],
    pending: [pending, setPending],
    history: [history, setHistory],
    reimbursements: [reimbursements, setReimbursements],
    exceptionalPaid: [exceptionalPaid, setExceptionalPaid],
    savingsAccounts: [savingsAccounts, setSavingsAccounts],
    savingsPending: [savingsPending, setSavingsPending],
    personalExpenses: [personalExpenses, setPersonalExpenses],
  };
  const commitWithUndo = (label, nextByKey) => {
    const changes = Object.entries(nextByKey).map(([key, next]) => {
      const [before, set] = lists[key];
      set(next);
      return { key, before, next };
    });
    clearTimeout(undoTimer.current);
    setUndo({ label, changes, at: Date.now() });
    undoTimer.current = setTimeout(() => setUndo(null), 5000);
  };
  const handleUndo = () => {
    if (!undo) return;
    undo.changes.forEach(({ key, before, next, restore }) => (restore ? restore() : lists[key][1](cur => restoreList(before, next, cur))));
    clearTimeout(undoTimer.current);
    setUndo(null);
  };

  // --- 3. LOGIQUE MÉTIER ---
  const totals = useMemo(() => {
    const totalFixed = fixedExpenses.reduce((acc, c) => acc + (Number(c.amount) || 0), 0);
    // `annualExpenses` héberge deux choses : les vraies provisions annuelles, et les
    // dépenses programmées depuis le dashboard (`noProvision`), qui portent seulement
    // des échéances datées et n'alimentent NI la provision mensuelle NI le virement.
    const provisions = annualExpenses.filter(e => !e.noProvision);
    const totalAnnual = provisions.reduce((acc, c) => acc + (Number(c.amount) || 0), 0);
    // La mensualité (montant/12) est TOUJOURS pleine, quelle que soit la date de démarrage.
    const provision = Math.round(totalAnnual / 12);
    // Charges communes partagées simplement par 2 (foyer à deux), sans exception.
    const virement = Math.ceil((totalFixed + provision) / 2);

    const totalPending = pending.reduce((acc, c) => acc + (Number(c.amount) || 0), 0);
    const totalReimbursed = reimbursements.reduce((acc, c) => acc + (Number(c.amount) || 0), 0);
    const totalPaid = exceptionalPaid.reduce((acc, c) => acc + (Number(c.amount) || 0), 0);

    const startCash = 0;
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonthIndex = now.getMonth();

    // Ancre de cumul : janvier 2026 (début du suivi). Le cumul des provisions est
    // CONTINU dans le temps et ne se réinitialise JAMAIS au 1er janvier. Les
    // régularisations annuelles se font manuellement via Dépenses / Recettes.
    const ANCHOR = 2026 * 12; // janvier 2026 en "mois absolus" (année * 12 + mois)
    const absMonth = (year, monthIndex) => year * 12 + monthIndex;

    // Nombre de mois provisionnés pour une charge, à un mois absolu cible :
    // - Sans date : compté en continu depuis l'ancre.
    // - Avec date : compté à partir du mois de démarrage (mois inclus), en continu.
    const monthsFor = (e, target) => {
      if (!e.startDate) return Math.max(0, target - ANCHOR);
      const d = new Date(e.startDate);
      return Math.max(0, target - absMonth(d.getFullYear(), d.getMonth()) + 1);
    };

    const accProvisionAt = (target) => provisions.reduce(
      (acc, e) => acc + ((Number(e.amount) || 0) / 12) * monthsFor(e, target),
      0
    );

    const realCash = Math.round(
      startCash + accProvisionAt(absMonth(currentYear, currentMonthIndex)) + totalReimbursed - totalPaid - totalPending
    );

    // --- GRAPHE DE PROJECTION (année `year`, Jan → Déc) ---
    // Calculé pour l'année en cours ET la suivante (bascule sur le dashboard).
    // Chaque flux est placé sur SON mois : une dépense de juin ne creuse que juin et
    // les mois suivants, jamais janvier à mai — y compris si elle est saisie plus tard.
    // Les flux sans date exploitable (ni `paidOn` ni `id` timestamp) restent appliqués
    // sur les 12 mois, ce qui reproduit le comportement d'avant la datation.
    const buildProjection = (year) => {
      const paidByMonth = Array(12).fill(0);
      const reimbByMonth = Array(12).fill(0);
      const paidLabels = Array.from({ length: 12 }, () => []);
      let paidBefore = 0, reimbBefore = 0;

      // Répartit un flux sur son mois. Antérieur à `year` ou non datable
      // → déjà acquis, appliqué dès janvier. Postérieur → hors de ce graphe.
      const spread = (list, byMonth, onBefore, labels) => {
        list.forEach(x => {
          const v = Number(x.amount) || 0;
          const d = flowOn(x);
          if (!d || d.getFullYear() < year) { onBefore(v); return; }
          if (d.getFullYear() > year) return;
          byMonth[d.getMonth()] += v;
          if (labels && x.label && !labels[d.getMonth()].includes(x.label)) labels[d.getMonth()].push(x.label);
        });
      };
      spread(exceptionalPaid, paidByMonth, v => { paidBefore += v; }, paidLabels);
      spread(reimbursements, reimbByMonth, v => { reimbBefore += v; }, null);

      // Échéances armées (prélèvements à venir, provisions ET dépenses programmées) :
      // elles creusent le graphe PAR ANTICIPATION. Elles ne touchent ni realCash ni le
      // virement — l'argent ne sort qu'au jour J, où elles deviennent de vraies dépenses.
      // Une échéance d'une année antérieure à `year` (ex. nov. 2026 vue depuis 2027)
      // sera sortie d'ici là : déduite dès janvier. Postérieure → hors de ce graphe.
      const dueByMonth = Array(12).fill(0);
      const dueLabels = Array.from({ length: 12 }, () => []);
      annualExpenses.forEach(e => {
        dueList(e).forEach(x => {
          const d = new Date(x.date);
          if (isNaN(d) || d.getFullYear() > year) return;
          if (d.getFullYear() < year) { paidBefore += Number(x.amount) || 0; return; }
          dueByMonth[d.getMonth()] += Number(x.amount) || 0;
          if (!dueLabels[d.getMonth()].includes(e.name)) dueLabels[d.getMonth()].push(e.name);
        });
      });

      let cumulReimb = 0, cumulOut = 0;
      return Array.from({ length: 12 }, (_, i) => {
        cumulReimb += reimbByMonth[i];
        // Ce que le mois consomme : dépenses réellement payées + échéances encore armées.
        const consomme = paidByMonth[i] + dueByMonth[i];
        // Solde AVANT la consommation du mois = sommet de la barre empilée.
        const avant = Math.round(
          startCash + accProvisionAt(absMonth(year, i))
          + reimbBefore + cumulReimb
          - paidBefore - cumulOut
          - totalPending
        );
        cumulOut += consomme;
        return {
          name: ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Juin', 'Juil', 'Août', 'Sep', 'Oct', 'Nov', 'Déc'][i],
          // Barre verte = ce qui reste APRÈS ; segment rouge empilé = la part consommée.
          solde: avant - Math.round(consomme),
          due: Math.round(consomme),
          dueLabel: [...paidLabels[i], ...dueLabels[i]].join(' · ')
        };
      });
    };
    const projections = { [currentYear]: buildProjection(currentYear), [currentYear + 1]: buildProjection(currentYear + 1) };

    return { virement, realCash, projections, provision, totalFixed, totalAnnual, totalPending };
  }, [fixedExpenses, annualExpenses, reimbursements, exceptionalPaid, pending]);

  // --- SOLDE EN DIRECT DU COMPTE JOINT (src/bankbalance.js) ---
  // Compte `kind:'bank'` rangé dans savings_accounts (hors Épargne) : il porte seulement le
  // point de départ `anchor: { date, amount, pending }`, les virements de chacun `transfers: [{ id, name, day }]`
  // et les virements validés en avance `received: { 'id:YYYY-MM': 'YYYY-MM-DD' }`. Le reste est dérivé des flux datés.
  const bankAccount = savingsAccounts.find(isBank) || null;
  const bankView = useMemo(() => {
    if (!bankAccount?.anchor) return null;
    const dated = (list) => list.map(x => { const d = flowOn(x); return { date: d ? isoOf(d) : null, amount: x.amount, at: Number(x.id) }; });
    const dues = annualExpenses.flatMap(e => dueList(e).map(x => ({ date: x.date, amount: x.amount, label: e.name })));
    return bankBalance({
      anchor: bankAccount.anchor, today: todayISO(), virement: totals.virement, fixed: fixedExpenses,
      paid: dated(exceptionalPaid), reimb: dated(reimbursements), pendingTotal: totals.totalPending, dues,
      transfers: bankAccount.transfers, received: bankAccount.received || {},
    });
  }, [bankAccount, annualExpenses, fixedExpenses, exceptionalPaid, reimbursements, totals]);
  const bankTransfers = bankAccount?.transfers?.length ? bankAccount.transfers
    : [{ id: 'v1', name: 'Thomas', day: 1 }, { id: 'v2', name: '', day: 1 }];
  const openBank = () => {
    setForm({
      label: '', amount: bankView ? String(bankView.balance).replace('.', ',') : '', cat: 'fixed',
      transfers: bankTransfers.map(t => ({ ...t, day: String(t.day || 1) })),
    });
    setModal({ open: true, type: 'bank' });
  };
  // Virement reçu AVANT sa date prévue : il compte aujourd'hui, et plus à sa date (bouton « Reçu »).
  const setTransferReceived = (key, date) => {
    if (!bankAccount) return;
    const received = { ...(bankAccount.received || {}) };
    if (date) received[key] = { date, at: Date.now() }; else delete received[key];
    setSavingsAccounts(savingsAccounts.map(a => (a.id === bankAccount.id ? { ...a, received } : a)));
  };

  // --- 4. LOGIQUES INDÉPENDANTES ---
  // Prix d'une ligne de fonds : VL live si dispo, sinon dernière VL en cache.
  const fundPrice = (h) => (vlMap[h.fundId]?.vl ?? h.lastVL ?? 0);
  // Valeur d'un compte : portefeuille = Σ(parts × VL) arrondi à l'euro ; sinon solde saisi.
  const accountValue = (acc) => acc.isPortfolio
    ? Math.round((acc.holdings || []).reduce((s, h) => s + (Number(h.shares) || 0) * fundPrice(h), 0) + (Number(acc.cash) || 0))
    : (Number(acc.balance) || 0);

  // Seuls le PEA et un compte-titres peuvent détenir des parts (détection par le
  // nom). Les autres comptes sont monétaires : leur crayon sert juste à renommer.
  const canHoldTitles = (acc) => acc.isPortfolio || /pea|titre/i.test(acc.name || '');

  const savingsTotal = useMemo(() => {
    return savingsAccounts.filter(isMoneyAccount).reduce((sum, acc) => {
      if (acc.isPortfolio) {
        const v = (acc.holdings || []).reduce((s, h) => s + (Number(h.shares) || 0) * (vlMap[h.fundId]?.vl ?? h.lastVL ?? 0), 0) + (Number(acc.cash) || 0);
        return sum + Math.round(v);
      }
      return sum + (Number(acc.balance) || 0);
    }, 0);
  }, [savingsAccounts, vlMap]);

  // Symboles des fonds détenus (pour savoir quelles VL rafraîchir).
  const portfolioSymbols = useMemo(() => {
    const s = new Set();
    savingsAccounts.forEach(a => { if (a.isPortfolio) (a.holdings || []).forEach(h => s.add(h.fundId)); });
    return Array.from(s);
  }, [savingsAccounts]);

  // Récupère les VL via la fonction serverless /api/vl (same-origin, sans CORS).
  const fetchVLs = async (symbols) => {
    const list = symbols && symbols.length ? symbols : portfolioSymbols;
    if (!list.length) return;
    setVlLoading(true);
    try {
      const results = await Promise.all(list.map(async (sym) => {
        try {
          const r = await fetch(`/api/vl?symbol=${encodeURIComponent(sym)}`);
          if (!r.ok) return null;
          const j = await r.json();
          return (typeof j.vl === 'number' && isFinite(j.vl)) ? { sym, vl: j.vl } : null;
        } catch { return null; }
      }));
      const now = Date.now();
      const updates = {};
      results.forEach(res => { if (res) updates[res.sym] = { vl: res.vl, at: now }; });
      if (Object.keys(updates).length) {
        setVlMap(prev => ({ ...prev, ...updates }));
        // Cache la dernière VL dans les lignes (reste lisible hors-ligne / si échec futur).
        setSavingsAccounts(prev => prev.map(a => a.isPortfolio ? {
          ...a,
          holdings: (a.holdings || []).map(h => updates[h.fundId]
            ? { ...h, lastVL: updates[h.fundId].vl, vlAt: now } : h)
        } : a));
      }
    } finally {
      setVlLoading(false);
    }
  };

  // Rafraîchit les VL au chargement et quand la liste des fonds détenus change.
  useEffect(() => {
    if (loading || !session) return;
    if (portfolioSymbols.length) fetchVLs(portfolioSymbols);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portfolioSymbols.join(','), loading]);

  const openPortfolio = (acc) => {
    const draft = {};
    BOURSO_FUNDS.forEach(f => {
      const h = (acc.holdings || []).find(x => x.fundId === f.id);
      draft[f.id] = h ? String(h.shares) : '';
    });
    // Compte simple : son solde est repris comme liquidités (rien ne disparaît
    // quand on ajoute des titres à un compte qui n'était pas encore portefeuille).
    const cashInit = acc.isPortfolio ? acc.cash : (acc.cash ?? acc.balance);
    draft._cash = (cashInit != null && cashInit !== 0) ? String(cashInit) : '';
    setPortfolioDraft(draft);
    setModal({ open: true, type: 'portfolio', data: acc });
    fetchVLs(BOURSO_FUNDS.map(f => f.id)); // VL fraîches pour l'aperçu
  };

  const handlePortfolioSave = () => {
    const acc = modal.data;
    const holdings = BOURSO_FUNDS.map(f => {
      const shares = parseFloat(String(portfolioDraft[f.id] ?? '').replace(',', '.'));
      const existing = (acc.holdings || []).find(h => h.fundId === f.id);
      return {
        fundId: f.id,
        shares: isFinite(shares) ? shares : 0,
        lastVL: existing?.lastVL ?? vlMap[f.id]?.vl ?? null,
        vlAt: existing?.vlAt ?? vlMap[f.id]?.at ?? null,
      };
    }).filter(h => h.shares > 0 && !(acc.dcaPlan && h.fundId === acc.dcaPlan.fundId));
    const cash = parseFloat(String(portfolioDraft._cash ?? '').replace(',', '.'));
    const safeCash = isFinite(cash) ? cash : 0;
    // Sans aucune part : le compte (re)devient un compte simple dont le solde = liquidités.
    // Avec un DCA Bourse, la ligne du fonds vient du journal et le compte reste un portefeuille.
    setSavingsAccounts(savingsAccounts.map(a => a.id === acc.id
      ? (a.dcaPlan ? DP.withHolding({ ...a, isPortfolio: true, holdings, cash: safeCash }, a.dcaPlan)
        : holdings.length
        ? { ...a, isPortfolio: true, holdings, cash: safeCash }
        : { id: a.id, name: a.name, balance: safeCash })
      : a));
    setModal({ open: false, type: '', data: null });
    setPortfolioDraft({});
    const syms = holdings.map(h => h.fundId);
    if (syms.length) fetchVLs(syms);
  };

  // --- CRYPTO (stocké dans savings_accounts avec kind:'crypto', affiché sur sa propre page) ---
  const cryptoAssets = savingsAccounts.filter(a => a.kind === 'crypto');
  // Liste affichée sur la page Épargne : comptes + la ligne Crypto (sentinelle) à la
  // position du bloc crypto dans savingsAccounts. Réordonner déplace le bloc entier.
  const savingsDisplay = [];
  savingsAccounts.forEach(a => {
    if (a.kind === 'crypto') {
      if (!savingsDisplay.includes(CRYPTO_ROW)) savingsDisplay.push(CRYPTO_ROW);
    } else if (!isRealEstate(a) && !isBank(a)) savingsDisplay.push(a);
  });
  // Le bien immobilier (page Immobilier) n'est pas dans la liste : on le réinjecte pour ne pas le perdre.
  const reorderSavings = (newList) => setSavingsAccounts([
    ...newList.flatMap(item => (item === CRYPTO_ROW ? cryptoAssets : [item])),
    ...savingsAccounts.filter(a => isRealEstate(a) || isBank(a)),
  ]);
  // Réordonner les cryptos (page Crypto) sans toucher à la position du bloc dans l'épargne.
  const reorderCryptos = (newList) => {
    let i = 0;
    setSavingsAccounts(prev => prev.map(a => (a.kind === 'crypto' ? newList[i++] : a)));
  };
  const cryptoSymbolsKey = cryptoAssets.map(a => a.sym).join(',');
  const cryptoPrice = (a) => (cryptoPrices[a.sym]?.price ?? a.lastPrice ?? 0);
  const cryptoValue = (a) => Math.round((Number(a.qty) || 0) * cryptoPrice(a));
  const cryptoTotal = cryptoAssets.reduce((s, a) => s + cryptoValue(a), 0);

  const fetchCryptoPrices = async (symbols) => {
    const list = [...new Set(symbols && symbols.length ? symbols : cryptoAssets.map(a => a.sym))];
    if (!list.length) return;
    setCryptoLoading(true);
    try {
      const r = await fetch(`/api/crypto?symbols=${encodeURIComponent(list.join(','))}`);
      if (r.ok) {
        const j = await r.json();
        const now = Date.now();
        const updates = {};
        Object.entries(j.prices || {}).forEach(([sym, p]) => {
          const n = Number(p);
          if (isFinite(n)) updates[sym] = { price: n, at: now };
        });
        if (Object.keys(updates).length) {
          setCryptoPrices(prev => ({ ...prev, ...updates }));
          setSavingsAccounts(prev => prev.map(a => (a.kind === 'crypto' && updates[a.sym])
            ? { ...a, lastPrice: updates[a.sym].price, priceAt: now } : a));
        }
      }
    } finally {
      setCryptoLoading(false);
    }
  };

  // Rafraîchit les cours au chargement et quand la liste des cryptos détenues change.
  useEffect(() => {
    if (loading || !session) return;
    if (cryptoAssets.length) fetchCryptoPrices(cryptoAssets.map(a => a.sym));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cryptoSymbolsKey, loading]);

  // --- PLAN BITCOIN + JOURNAL (specs 2026-12-09) : règles dans src/btcplan.js, état dans btcAsset.plan ---
  // Avec un plan, la quantité BTC est DÉRIVÉE du journal d'ordres (plan.orders) ; `qty`
  // est gardé synchronisé pour le reste de l'app (totaux crypto / épargne).
  const btcAsset = cryptoAssets.find(a => a.sym === 'BTC') || null;
  // Historique de cours chargé depuis le début du DCA (ou le 1er ordre) : zone du jour
  // pour les saisies antérieures. Plafonné à 5000 jours (limite de /api/btc).
  const btcOrdersFirst = [
    ...(btcAsset?.plan?.orders || []).map(o => o.date),
    ...(btcAsset?.plan?.startMonth ? [`${btcAsset.plan.startMonth}-01`] : []),
  ].reduce((m, d) => (d < m ? d : m), '9999-12-31');
  const btcHistoryDays = btcOrdersFirst !== '9999-12-31'
    ? Math.min(5000, Math.max(365, Math.ceil((Date.now() - new Date(btcOrdersFirst).getTime()) / 86400000) + 30)) : 365;
  const fetchBtcMarket = async () => {
    try {
      const r = await fetch(`/api/btc?days=${btcHistoryDays}`);
      if (!r.ok) return;
      const m = await r.json();
      if (!Number.isFinite(m?.price)) return;
      const market = { ...m, at: new Date().toISOString() };
      setBtcMarket(market);
      // Cache du dernier marché (sans l'historique, trop lourd pour la base) dans le plan,
      // et enregistre les réarmements de cycle observés (nouvel ATH, cours < 1,5 × PRU).
      const { history: _h, ...lite } = market;
      setSavingsAccounts(prev => prev.map(a => {
        if (!(a.kind === 'crypto' && a.sym === 'BTC' && a.plan)) return a;
        return { ...a, plan: bare(syncCycle(derivePlan({ ...a.plan, market: lite }), lite)) };
      }));
    } catch {
      /* repli sur plan.market */
    }
  };
  useEffect(() => {
    if (loading || !session || !btcAsset) return;
    fetchBtcMarket();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, !!btcAsset, btcHistoryDays]);

  // Migration vers le journal (choix « zéro strict ») : plan v1 → journal vide, quantité 0.
  useEffect(() => {
    if (loading || !session || loadedFor !== session.user.id) return;
    if (btcAsset?.plan && (!Array.isArray(btcAsset.plan.orders) || btcAsset.plan.reserveInit === undefined)) {
      setSavingsAccounts(prev => prev.map(a => {
        if (a.id !== btcAsset.id) return a;
        if (Array.isArray(a.plan.orders)) return { ...a, plan: migratePlan(a.plan) }; // v2 → v3 (réserve dérivée)
        const m = migratePlan(a.plan);
        return { ...a, plan: { ...m, v1: { ...m.v1, qty: a.qty } }, qty: 0 };
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, loadedFor, btcAsset?.plan]);

  const btcToday = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const btcView = useMemo(() => {
    if (!btcAsset?.plan) return null;
    const stored = derivePlan(btcAsset.plan);
    const stats = ordersStats(stored.orders || []);
    const { market, stale } = marketOrCache(btcMarket, stored);
    const ctx = { market, history: btcMarket?.history || [], today: btcToday };
    const months = monthHistory(stored, ctx), streak = dcaStreak(stored, ctx);
    if (!market) return { plan: stored, market: null, stale, stats, months, streak };
    const plan = syncCycle(stored, market);
    const qty = stats.qty;
    return {
      plan, market, stale, qty, stats, ctx, months, streak,
      zone: zoneFor(market.mayer), advice: currentAdvice(plan, ctx), pockets: pockets(qty, plan),
      next: nextThresholds(plan, qty, market), kept: keptStats(plan), dip: dipBonus(plan, ctx),
    };
  }, [btcAsset, btcMarket, btcToday]);
  const btcCtx = btcView?.ctx || { market: null, history: btcMarket?.history || [], today: btcToday };

  const [cryptoView, setCryptoView] = useState('list'); // 'list' | 'btc' (page Bitcoin), non persisté

  const openBtcPlan = () => {
    const p = btcAsset?.plan ? derivePlan(btcAsset.plan) : null;
    const steps = p?.dcaSteps?.length ? p.dcaSteps
      : [{ from: p?.startMonth || btcToday.slice(0, 7), amount: p?.dcaBase || '' }];
    setForm({
      startMonth: p?.startMonth || '',
      dcaSteps: steps.map((x, i) => ({ id: i + 1, from: x.from, amount: String(x.amount ?? '') })),
      reserveEur: p ? String(Math.round((p.reserveEur ?? p.reserve ?? 0) * 100) / 100) : '',
      reserveEurc: p ? String(Math.round((p.reserveEurc ?? 0) * 100) / 100) : '',
      buyDone: p?.cycle?.buyDone || [], sellDone: p?.cycle?.sellDone || [],
    });
    setModal({ open: true, type: 'btc_plan', data: btcAsset });
  };

  const handleBtcPlanSave = () => {
    if (!btcAsset) return;
    const reserveEur = Math.max(0, toNum(form.reserveEur) || 0), reserveEurc = Math.max(0, toNum(form.reserveEurc) || 0);
    const reserve = reserveEur + reserveEurc;
    const dcaSteps = (form.dcaSteps || []).map(x => ({ from: x.from, amount: toNum(x.amount) })).filter(x => /^\d{4}-\d{2}$/.test(x.from || '') && x.amount > 0);
    if (!dcaSteps.length) { setForm({ ...form, err: 'Indique ton DCA mensuel et le mois où il commence.' }); return; }
    const startMonth = /^\d{4}-\d{2}$/.test(form.startMonth || '') ? form.startMonth : null;
    const dcaBase = [...dcaSteps].sort((a, b) => (a.from < b.from ? -1 : 1)).pop().amount;
    // Renforts : plus de case à cocher, ils se déduisent des ordres (btcplan.buyTiers) ; on garde le stocké tel quel.
    const buyDone = btcAsset.plan?.cycle?.buyDone || [], sellDone = form.sellDone || [];
    const p = btcAsset.plan;
    // Jamais l'historique du graphe en base : marché « léger » seulement.
    const { history: _h, ...lite } = btcMarket || p?.market || {};
    const market = lite.price ? lite : null;
    if (p) {
      const qty = ordersStats(migratePlan(p).orders).qty;
      const plan = updatePlan(p, { dcaBase, reserveEur, reserveEurc, buyDone, sellDone, startMonth, dcaSteps, today: btcToday }, qty, market);
      setSavingsAccounts(prev => prev.map(a => (a.id === btcAsset.id ? { ...a, plan, qty } : a)));
    } else {
      // Zéro strict : le journal démarre vide, la quantité BTC repart de 0.
      const plan = updatePlan(migratePlan(newPlan({ dcaBase, reserve, buyDone, sellDone }, 0, market)), { dcaBase, reserveEur, reserveEurc, buyDone, sellDone, startMonth, dcaSteps, today: btcToday }, 0, market);
      setSavingsAccounts(prev => prev.map(a => (a.id === btcAsset.id ? { ...a, plan, qty: 0 } : a)));
    }
    setModal({ open: false, type: '', data: null });
  };

  // Saisie d'un ordre (un seul tiroir) : mode 'advice' (le conseil du moment), 'dca'
  // (valider un DCA, date modifiable), 'pause', 'sell' (conseil de vente), 'libre', ou
  // correction (editId). La ventilation DCA / renfort / libre est automatique et
  // modifiable (partsManual).
  const openBtcOrder = (mode, month = '') => {
    const price = btcView?.market?.price || 0;
    const a = btcView?.advice;
    let side = 'buy', eur = '', btc = '';
    if (mode === 'advice') eur = a?.buyTotal || 0;
    if (mode === 'dca') eur = a ? (a.dca || a.planned) : '';
    if (mode === 'bonus') eur = btcView?.dip ? Math.max(0, btcView.dip.amount - btcView.dip.libre) : '';
    if (mode === 'pause') { eur = 0; btc = 0; }
    if (mode === 'sell') { side = 'sell'; btc = a?.sell.btc || 0; eur = a?.sell.eur || 0; }
    if (eur !== '' && btc === '' && price) btc = eur / price;
    const f = (v) => (v === '' ? '' : String(Number(Number(v).toFixed(8))));
    const past = month && month !== btcToday.slice(0, 7);
    setForm({ side, date: past ? `${month}-01` : btcToday, month, eur: past ? '' : f(eur), btc: past ? '' : f(btc), fee: '', partsManual: false });
    setModal({ open: true, type: 'btc_order', data: { mode } });
  };
  const openEditOrder = (o) => {
    const ps = o.parts || {};
    setForm({
      side: o.side, date: o.date, month: o.att || '', eur: String(o.eur), btc: String(o.btc), fee: o.fee != null ? String(o.fee) : '', partsManual: true,
      pDca: String(ps.dca || 0), pRenfort: String(ps.renfort || 0), pProfit: String(ps.profit || 0),
    });
    setModal({ open: true, type: 'btc_order', data: { mode: 'edit', editId: o.id } });
  };

  // Cours BTC de référence d'un ordre (frais par déduction) : cours en direct si l'ordre
  // est daté d'aujourd'hui, sinon clôture du jour dans l'historique ; null si inconnu.
  const btcPriceOn = (date) => {
    if (!date) return null;
    if (date === btcToday) return btcView?.market?.price || null;
    return (btcMarket?.history || []).find(h => h[0] === date)?.[1] ?? null;
  };

  const btcFormParts = () => {
    if (!form.partsManual) return undefined;
    const eur = toNum(form.eur) || 0;
    if (form.side === 'sell') {
      const profit = toNum(form.pProfit) || 0;
      return { dca: 0, renfort: 0, profit, libre: Math.round((eur - profit) * 100) / 100 };
    }
    const dca = toNum(form.pDca) || 0, renfort = toNum(form.pRenfort) || 0;
    return { dca, renfort, profit: 0, libre: Math.round((eur - dca - renfort) * 100) / 100 };
  };

  const btcOrderResult = () => {
    const { editId } = modal.data || {};
    if (!btcAsset?.plan) return null;
    const eur = toNum(form.eur), btc = toNum(form.btc);
    if (!(eur >= 0) || !(btc >= 0)) return null;
    const plan = migratePlan(btcAsset.plan);
    const fee = String(form.fee ?? '').trim() === '' ? null : toNum(form.fee);
    if (fee != null && !(fee >= 0)) return null;
    const input = { date: form.date, month: form.month || undefined, side: form.side, eur, btc, price: btcPriceOn(form.date), fee, parts: btcFormParts() };
    if (editId) return updateOrder(plan, btcCtx, editId, input);
    return addOrder(plan, btcCtx, input);
  };

  const handleBtcOrderSave = () => {
    const plan = btcOrderResult();
    if (!plan) { setForm({ ...form, err: form.side === 'sell' ? 'Vérifie les montants : une vente doit porter sur des BTC détenus à sa date.' : 'Vérifie la date, les montants (un achat payé doit avoir des BTC reçus) et la répartition (pas de part négative).' }); return; }
    const qty = ordersStats(plan.orders).qty;
    setSavingsAccounts(prev => prev.map(a => (a.id === btcAsset.id ? { ...a, plan, qty } : a)));
    setModal({ open: false, type: '', data: null });
  };

  // Suppression d'un ordre, annulable 5 s (restaure la ligne BTC entière).
  const deleteBtcOrder = (o) => {
    const before = btcAsset;
    const plan = removeOrder(migratePlan(before.plan), o.id);
    if (!plan) return;
    const after = { ...before, plan, qty: ordersStats(plan.orders).qty };
    setSavingsAccounts(prev => prev.map(a => (a.id === before.id ? after : a)));
    clearTimeout(undoTimer.current);
    setUndo({ label: 'Ordre supprimé', changes: [{ restore: () => setSavingsAccounts(cur => cur.map(a => (a.id === before.id ? before : a))) }], at: Date.now() });
    undoTimer.current = setTimeout(() => setUndo(null), 5000);
  };

  const openAddCrypto = () => {
    const held = new Set(cryptoAssets.map(a => a.sym));
    const first = CRYPTOS.find(c => !held.has(c.sym));
    setCryptoDraft({ sym: first ? first.sym : '', qty: '' });
    setModal({ open: true, type: 'add_crypto', data: null });
    fetchCryptoPrices(CRYPTOS.map(c => c.sym));
  };

  const openEditCrypto = (a) => {
    setCryptoDraft({ sym: a.sym, qty: String(a.qty) });
    setModal({ open: true, type: 'edit_crypto', data: a });
    fetchCryptoPrices([a.sym]);
  };

  const handleCryptoSave = () => {
    const qty = parseFloat(String(cryptoDraft.qty ?? '').replace(',', '.'));
    if (!cryptoDraft.sym || !isFinite(qty) || qty <= 0) return;
    const existing = cryptoAssets.find(a => a.sym === cryptoDraft.sym);
    if (modal.type === 'edit_crypto') {
      setSavingsAccounts(savingsAccounts.map(x => x.id === modal.data.id ? { ...x, qty } : x));
    } else if (existing) {
      setSavingsAccounts(savingsAccounts.map(x => x.id === existing.id ? { ...x, qty } : x));
    } else {
      setSavingsAccounts([...savingsAccounts, {
        id: Date.now(), kind: 'crypto', sym: cryptoDraft.sym, qty,
        lastPrice: cryptoPrices[cryptoDraft.sym]?.price ?? null,
        priceAt: cryptoPrices[cryptoDraft.sym]?.at ?? null,
      }]);
    }
    setModal({ open: false, type: '', data: null });
    setCryptoDraft({});
    fetchCryptoPrices([cryptoDraft.sym]);
  };

  // --- IMMOBILIER (stocké dans savings_accounts avec kind:'realestate', page dédiée) ---
  // Un seul bien ; tout est dérivé au rendu depuis les paramètres du prêt (cf. src/realestate.js).
  const realEstate = savingsAccounts.find(isRealEstate) || null;
  const reStats = useMemo(() => (realEstate ? realEstateStats(realEstate, undefined, reGrowth) : null), [realEstate, reGrowth]);
  const openRealEstate = () => {
    const src = realEstate || REALESTATE_DEFAULTS;
    const loan = { ...REALESTATE_DEFAULTS.loan, ...(src.loan || {}) };
    setForm({
      label: src.name || '', amount: String(src.value ?? ''), apport: String(src.apport ?? ''),
      releaseFees: String(src.releaseFees ?? REALESTATE_DEFAULTS.releaseFees),
      principal: String(loan.principal), rate: String(loan.rate), payment: String(loan.payment),
      insurance: String(loan.insurance), deferred: String(loan.deferred), months: String(loan.months),
      iraFreeAfter: String(loan.iraFreeAfter ?? ''),
      firstDue: loan.firstDue || '', cat: 'fixed', targetAccount: '', startDate: '',
    });
    setModal({ open: true, type: 'realestate', data: realEstate });
  };
  const handleRealEstateSave = () => {
    const num = (k) => parseFloat(String(form[k] ?? '').replace(',', '.'));
    const value = num('amount'), principal = num('principal'), payment = num('payment'), months = Math.floor(num('months'));
    if (!(value > 0) || !(principal > 0) || !(payment > 0) || !(months > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(form.firstDue || '')) return;
    const item = {
      id: realEstate?.id ?? Date.now(), kind: 'realestate', name: (form.label || '').trim() || 'Bien immobilier',
      value, apport: num('apport') || 0, releaseFees: num('releaseFees') || 0,
      loan: {
        principal, rate: num('rate') || 0, payment, insurance: num('insurance') || 0,
        deferred: Math.max(0, Math.floor(num('deferred') || 0)), months, firstDue: form.firstDue,
        iraFreeAfter: Math.max(0, Math.floor(num('iraFreeAfter') || 0)),
      },
    };
    setSavingsAccounts(realEstate ? savingsAccounts.map(a => (a.id === realEstate.id ? item : a)) : [...savingsAccounts, item]);
    setModal({ open: false, type: '', data: null });
    setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' });
  };
  const fmtDate = (d) => (d ? d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
  const fmtDuration = (n) => {
    const y = Math.floor(n / 12), m = n % 12;
    return [y ? `${y} an${y > 1 ? 's' : ''}` : '', m ? `${m} mois` : ''].filter(Boolean).join(' ') || '0 mois';
  };

  // Vraies provisions annuelles (onglet Charges communes), hors dépenses programmées.
  const provisionItems = useMemo(() => annualExpenses.filter(e => !e.noProvision), [annualExpenses]);

  // Dépenses programmées (factures datées hors prévisionnel), affichées sur le dashboard.
  const scheduledExpenses = useMemo(
    () => annualExpenses.filter(e => e.noProvision && dueList(e).length > 0),
    [annualExpenses]
  );

  const personalTotal = useMemo(() => {
    return personalExpenses.reduce((acc, c) => acc + (Number(c.amount) || 0), 0);
  }, [personalExpenses]);

  const savingsPendingTotal = useMemo(() => {
    return savingsPending.reduce((acc, c) => acc + (Number(c.amount) || 0), 0);
  }, [savingsPending]);

  const handleSavingsTransaction = (isIncome) => {
    const val = toNum(form.amount);
    if (isNaN(val)) { setFormError('Indique un montant, par exemple 84,90.'); return; }
    if (!form.targetAccount) { setFormError('Choisis le compte concerné.'); return; }

    setSavingsAccounts(savingsAccounts.map(acc => {
      if (acc.id === form.targetAccount) {
        return { ...acc, balance: isIncome ? acc.balance + val : acc.balance - val };
      }
      return acc;
    }));
    setModal({ open: false, type: '', data: null });
    setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' });
  };

  const handleSavingsAdvance = () => {
    const val = toNum(form.amount);
    if (isNaN(val) || val <= 0) { setFormError('Indique un montant supérieur à 0, par exemple 84,90.'); return; }
    // Cumul sur une avance existante : le compte cible est déjà porté par l'avance,
    // on ne redemande donc ni le libellé ni le compte.
    const existing = form.targetPending ? savingsPending.find(p => p.id === form.targetPending) : null;
    const sharedId = Date.now();
    if (existing) {
      setSavingsPending(savingsPending.map(p => p.id === existing.id ? { ...p, amount: p.amount + val } : p));
      setSavingsAccounts(savingsAccounts.map(acc => acc.id === existing.targetAccountId ? { ...acc, balance: acc.balance - val } : acc));
      addEntry(sharedId, `Ajout avance Épargne: ${existing.label}`, val, 'advance');
    } else {
      if (!form.targetAccount || !form.label) return;
      setSavingsPending([...savingsPending, { id: sharedId, label: form.label, amount: val, targetAccountId: form.targetAccount }]);
      setSavingsAccounts(savingsAccounts.map(acc => acc.id === form.targetAccount ? { ...acc, balance: acc.balance - val } : acc));
      addEntry(sharedId, `Avance Épargne: ${form.label}`, val, 'advance');
    }
    setModal({ open: false, type: '', data: null });
    setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' });
  };

  // Retire toutes les échéances d'une provision (la provision elle-même est conservée).
  const clearDueDate = (id) => {
    setAnnualExpenses(annualExpenses.map(x => x.id === id ? { ...x, dueSchedule: [], dueDate: null, dueAmount: null } : x));
    setModal({ open: false, type: '', data: null });
    setDueDraft([]);
  };

  // Lignes valides du brouillon d'échéances, triées (incomplètes ignorées).
  const cleanDueDraft = () => dueDraft
    .map(d => ({ id: d.id, date: d.date, amount: parseFloat(String(d.amount).replace(',', '.')) }))
    .filter(d => d.date && !isNaN(d.amount) && d.amount > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  // Dépense programmée depuis le dashboard : une facture connue d'avance, hors
  // prévisionnel. Rangée dans `annualExpenses` avec `noProvision` — elle réutilise
  // toute la mécanique des échéances (jour J, graphe) sans alimenter la provision.
  const handleScheduledSave = () => {
    const sched = cleanDueDraft();
    const name = (form.label || '').trim();
    if (!sched.length || !name) return;
    const total = Math.round(sched.reduce((a, d) => a + d.amount, 0));
    const editing = modal.data;
    if (editing) {
      setAnnualExpenses(annualExpenses.map(x => x.id === editing.id
        ? { ...x, name, amount: total, dueSchedule: sched } : x));
    } else {
      setAnnualExpenses([...annualExpenses, {
        id: Date.now(), name, amount: total, startDate: null, noProvision: true, dueSchedule: sched
      }]);
    }
    setModal({ open: false, type: '', data: null });
    setDueDraft([]);
    setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' });
  };

  // Enregistre la liste d'échéances saisie dans la modale.
  const handleDueSave = () => {
    const clean = cleanDueDraft();
    setAnnualExpenses(annualExpenses.map(x => x.id === modal.data.id
      ? { ...x, dueSchedule: clean, dueDate: null, dueAmount: null }
      : x));
    setModal({ open: false, type: '', data: null });
    setDueDraft([]);
  };

  const togglePersonalPaid = (id) => {
    setPersonalExpenses(personalExpenses.map(p => p.id === id ? { ...p, isPaid: !p.isPaid } : p));
  };

  const updatePersonalComment = (id, comment) => {
    setPersonalExpenses(personalExpenses.map(p => p.id === id ? { ...p, comment } : p));
  };

  // --- HELPER LOG ---
  const addEntry = (id, label, amount, type) => {
    const newLog = {
      id: id, label, amount, type,
      date: new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })
    };
    setHistory([newLog, ...history]);
  };

  const getIcon = (name) => {
    const n = (name || '').toLowerCase();
    if (n.includes('crédit') || n.includes('immo')) return <Home size={18} />;
    if (n.includes('charges') || n.includes('engie') || n.includes('eau')) return <Zap size={18} />;
    if (n.includes('crèche') || n.includes('santé')) return <HeartPulse size={18} />;
    return <Receipt size={18} />;
  };

  // --- GESTION FORMULAIRES ---
  const handleAbsorb = () => {
    const debt = modal.data;
    const sharedId = Date.now();
    // Même écriture qu'avant (cf. addEntry), mais annulable pendant 5 s.
    const log = (label) => ({ id: sharedId, label, amount: debt.amount, type: 'payment', date: new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' }) });

    if (modal.type === 'repay_savings_advance') {
      commitWithUndo(`${debt.label} absorbée`, {
        savingsPending: savingsPending.filter(p => p.id !== debt.id),
        history: [log(`Absorbé Épargne: ${debt.label}`), ...history],
      });
    } else {
      commitWithUndo(`${debt.label} absorbée`, {
        pending: pending.filter(p => p.id !== debt.id),
        exceptionalPaid: [...exceptionalPaid, { id: sharedId, label: debt.label, amount: debt.amount, paidOn: todayISO() }],
        history: [log(`Absorbé: ${debt.label}`), ...history],
      });
    }

    setModal({ open: false, type: '', data: null });
    setForm({ label: '', amount: '', cat: 'fixed' });
  };

  const handleDeleteHistory = (item) => {
    const next = { history: history.filter(h => h.id !== item.id) };
    if (item.type === 'payment') next.exceptionalPaid = exceptionalPaid.filter(p => p.id !== item.id);
    else if (item.type === 'reimb') next.reimbursements = reimbursements.filter(r => r.id !== item.id);
    commitWithUndo(`Écriture « ${item.label} » supprimée`, next);
  };

  const handleEditHistory = (item) => {
    setForm({ label: item.label, amount: item.amount, cat: 'fixed' });
    setModal({ open: true, type: 'edit_history', data: item });
  };

  // --- DCA BOURSE (spec 2026-12-09-dca-bourse) : règles dans src/dcaplan.js, état dans la ligne PEA (dcaPlan) ---
  // Le journal fait foi pour les parts du fonds Bourso Monde du PEA (DP.withHolding).
  // Simulateur de projection de l'onglet Bourse : jamais enregistré.
  const [projRate, setProjRate] = useState(8);        // rendement annuel simulé (%)
  const [projYears, setProjYears] = useState(25);     // durée (ans)
  const [projStep, setProjStep] = useState(0);        // hausse annuelle du versement (%)
  const [projMonthly, setProjMonthly] = useState(''); // versement simulé ('' = DCA actuel)
  const [projReal, setProjReal] = useState(false);    // en euros d'aujourd'hui (inflation 2 %)
  const [stockMarket, setStockMarket] = useState(null); // { fund, index, at } live, historique jamais stocké
  const peaAccount = savingsAccounts.find(a => a.dcaPlan) || savingsAccounts.find(a => isMoneyAccount(a) && /pea/i.test(a.name || '')) || null;
  const dcaPlan = peaAccount?.dcaPlan || null;
  const fetchStockMarket = async () => {
    try {
      const r = await fetch('/api/stock?days=7000');
      if (!r.ok) return;
      const m = await r.json();
      if (!Number.isFinite(m?.fund?.price) || !Number.isFinite(m?.index?.ath)) return;
      const market = { ...m, at: new Date().toISOString() };
      setStockMarket(market);
      // Dernier marché « léger » gardé dans le plan (repli hors ligne) + réarmement des paliers.
      const lite = { fund: { price: m.fund.price, at: m.fund.at }, index: { price: m.index.price, ath: m.index.ath, athAt: m.index.athAt, drawdown: m.index.drawdown }, at: market.at };
      setSavingsAccounts(prev => prev.map(a => (a.dcaPlan ? { ...a, dcaPlan: DP.syncCycle({ ...a.dcaPlan, market: lite }, lite.index) } : a)));
    } catch {
      /* repli sur dcaPlan.market */
    }
  };
  useEffect(() => {
    if (loading || !session || loadedFor !== session.user.id || !dcaPlan) return;
    fetchStockMarket();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, loadedFor, !!dcaPlan]);

  // DCA automatique : l'ordre du 11 s'inscrit tout seul dès que sa VL est publiée.
  // Recalculé dans le setState : rejouable sans doublon (mois validé ou sauté ignoré).
  useEffect(() => {
    const hist = stockMarket?.fund?.history;
    if (loading || !session || loadedFor !== session.user.id || !dcaPlan || !hist?.length) return;
    if (!DP.autoOrders(dcaPlan, hist, btcToday).length) return;
    setSavingsAccounts(prev => prev.map(a => {
      if (!a.dcaPlan) return a;
      const add = DP.autoOrders(a.dcaPlan, hist, btcToday);
      return add.length ? DP.withHolding(a, { ...a.dcaPlan, orders: [...(a.dcaPlan.orders || []), ...add] }) : a;
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, loadedFor, dcaPlan, stockMarket]);

  const dcaView = useMemo(() => {
    if (!dcaPlan) return null;
    const index = stockMarket?.index || dcaPlan.market?.index || null;
    const plan = index ? DP.syncCycle(dcaPlan, index) : dcaPlan;
    const stats = DP.dcaStats(plan.orders);
    const holding = (peaAccount?.holdings || []).find(h => h.fundId === plan.fundId);
    const vl = vlMap[plan.fundId]?.vl ?? holding?.lastVL ?? stockMarket?.fund?.price ?? plan.market?.fund?.price ?? 0;
    const months = DP.dcaMonths(plan, btcToday);
    return {
      plan, index, stats, vl, months, streak: DP.dcaStreak(months),
      pending: index ? DP.pendingTier(plan, index, btcToday.slice(0, 7)) : null,
      stale: !stockMarket && !!plan.market,
      dip: DP.dipBonus(plan, stockMarket?.index, btcToday),
    };
  }, [dcaPlan, stockMarket, vlMap, peaAccount, btcToday]);
  const dcaCtx = { index: dcaView?.index || null, today: btcToday };
  // VL du fonds à une date (dernière publiée à cette date), pour proposer le prix d'un ordre.
  const fundVlOn = (date) => {
    let v = null;
    for (const x of stockMarket?.fund?.history || []) { if (x[0] <= date) v = x[1]; else break; }
    return v;
  };
  const savePea = (plan) => {
    if (peaAccount) setSavingsAccounts(prev => prev.map(a => (a.id === peaAccount.id ? DP.withHolding(a, plan) : a)));
    else setSavingsAccounts(prev => [...prev, DP.withHolding({ id: Date.now(), name: 'PEA', isPortfolio: true, holdings: [], cash: 0 }, plan)]);
    if (vlMap[plan.fundId] == null) fetchVLs([plan.fundId]);
  };

  const openDcaPlan = () => {
    const steps = dcaPlan?.dcaSteps?.length ? dcaPlan.dcaSteps : [{ from: btcToday.slice(0, 7), amount: '' }];
    setForm({ dcaSteps: steps.map((x, i) => ({ id: i + 1, from: x.from, amount: String(x.amount ?? '') })) });
    setModal({ open: true, type: 'dca_plan', data: null });
  };
  const handleDcaPlanSave = () => {
    const dcaSteps = (form.dcaSteps || []).map(x => ({ from: x.from, amount: toNum(x.amount) }))
      .filter(x => /^\d{4}-\d{2}$/.test(x.from || '') && x.amount > 0).sort((a, b) => (a.from < b.from ? -1 : 1));
    if (!dcaSteps.length) { setForm({ ...form, err: 'Indique ton DCA mensuel et le mois où il a commencé.' }); return; }
    const base = dcaPlan || DP.newDcaPlan({ startMonth: dcaSteps[0].from, amount: dcaSteps[0].amount });
    savePea({ ...base, startMonth: dcaSteps[0].from, dcaSteps });
    setModal({ open: false, type: '', data: null });
  };

  // Ordre manuel (renfort, achat libre, ordre ancien) ou correction d'un ordre (editId).
  const openDcaOrder = (mode, month = '') => {
    const amount = mode === 'renfort' ? dcaView?.pending?.amount || ''
      : mode === 'bonus' && dcaView?.dip ? Math.max(0, dcaView.dip.amount - dcaView.dip.libre) : '';
    const date = month && month !== btcToday.slice(0, 7) ? `${month}-${String(DP.EXEC_DAY).padStart(2, '0')}` : btcToday;
    const vl = fundVlOn(date);
    setForm({ date, month, eur: amount ? String(amount) : '', shares: amount && vl ? String(Math.round(amount / vl * 10000) / 10000) : '', fee: '', partsManual: false });
    setModal({ open: true, type: 'dca_order', data: { mode } });
  };
  const openEditDcaOrder = (o) => {
    const ps = o.parts || {};
    setForm({ date: o.date, month: o.month || '', eur: String(o.eur), shares: String(o.shares), fee: o.fee != null ? String(o.fee) : '', partsManual: true, pDca: String(ps.dca || 0), pRenfort: String(ps.renfort || 0) });
    setModal({ open: true, type: 'dca_order', data: { mode: 'edit', editId: o.id, auto: !!o.auto } });
  };
  const dcaOrderResult = () => {
    if (!dcaPlan) return null;
    const eur = toNum(form.eur), shares = toNum(form.shares);
    const fee = String(form.fee ?? '').trim() === '' ? null : toNum(form.fee);
    if (fee != null && !(fee >= 0)) return null;
    let parts;
    if (form.partsManual) {
      const dca = toNum(form.pDca) || 0, renfort = toNum(form.pRenfort) || 0;
      parts = { dca, renfort, libre: Math.round((eur - dca - renfort) * 100) / 100 };
    }
    const input = { date: form.date, eur, shares, price: fundVlOn(form.date), fee, parts, month: form.month || undefined };
    const { editId } = modal.data || {};
    return editId ? DP.updateDcaOrder(dcaPlan, editId, input) : DP.addDcaOrder(dcaPlan, input, dcaCtx);
  };
  const handleDcaOrderSave = () => {
    const plan = dcaOrderResult();
    if (!plan) { setForm({ ...form, err: 'Vérifie la date, le montant et les parts (supérieurs à 0), et la répartition (pas de part négative, somme = montant).' }); return; }
    savePea(plan);
    setModal({ open: false, type: '', data: null });
  };
  // Suppression annulable : l'ordre du DCA d'un mois rend ce mois « sauté » (pas recréé) ;
  // l'annulation remet la ligne PEA entière, donc aussi le mois.
  const deleteDcaOrder = (o) => {
    const before = peaAccount;
    const plan = DP.removeDcaOrder(before.dcaPlan, o.id);
    if (!plan) return;
    const after = DP.withHolding(before, plan);
    setSavingsAccounts(prev => prev.map(a => (a.id === before.id ? after : a)));
    clearTimeout(undoTimer.current);
    setUndo({ label: 'Ordre supprimé', changes: [{ restore: () => setSavingsAccounts(cur => cur.map(a => (a.id === before.id ? before : a))) }], at: Date.now() });
    undoTimer.current = setTimeout(() => setUndo(null), 5000);
  };
  const handleSkipTier = () => { if (dcaPlan && dcaView?.index) savePea(DP.skipTier(dcaPlan, dcaView.index)); };
  const handleUnskip = (m) => { if (dcaPlan) savePea(DP.unskipMonth(dcaPlan, m)); };

  // --- ASSURANCE VIE : sous-page d'Épargne. Règles dans src/assurancevie.js, journal rangé
  // dans la ligne « Assurance vie » (clé `av`) ; dès la 1re opération, son solde = le journal.
  const [savingsView, setSavingsView] = useState('list'); // 'list' | 'av', non persisté
  const [avSimAmount, setAvSimAmount] = useState('');     // simulateur de retrait : jamais enregistré
  const [avSimCouple, setAvSimCouple] = useState(false);  // abattement couple marié / pacsé
  const avAccount = savingsAccounts.find(a => a.av) || savingsAccounts.find(a => isMoneyAccount(a) && !a.isPortfolio && /assurance.?vie/i.test(a.name || '')) || null;
  const avView = useMemo(() => (avAccount?.av ? { av: avAccount.av, stats: AV.avStats(avAccount.av, btcToday) } : null), [avAccount, btcToday]);
  const avSupports = [...new Set([AV.EURO_FUND, ...Object.keys(avView?.stats.bySupport || {})])];
  const saveAv = (av) => {
    if (avAccount) setSavingsAccounts(prev => prev.map(a => (a.id === avAccount.id ? AV.withAv(a, av) : a)));
    else setSavingsAccounts(prev => [...prev, AV.withAv({ id: Date.now(), name: 'Assurance vie', balance: 0 }, av)]);
  };
  const openAvSetup = () => {
    setForm({ openedOn: avAccount?.av?.openedOn || '', firstAmount: '', err: '' });
    setModal({ open: true, type: 'av_setup', data: null });
  };
  const handleAvSetup = () => {
    const { openedOn } = form;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(openedOn || '')) { setForm({ ...form, err: "Indique la date d'ouverture du contrat." }); return; }
    let av = { ...(avAccount?.av || AV.newAv({ openedOn })), openedOn };
    const first = toNum(form.firstAmount);
    if (!(av.ops || []).length && first > 0) av = AV.addOp(av, { type: 'versement', date: openedOn, amount: first, note: "Versement à l'ouverture" });
    if (!av) { setForm({ ...form, err: 'Vérifie le montant du premier versement.' }); return; }
    saveAv(av);
    setSavingsView('av');
    setModal({ open: false, type: '', data: null });
  };
  const openAvOp = (type, op = null) => {
    setForm(op
      ? { avType: op.type, date: op.date, amount: String(op.amount), support: op.support || AV.EURO_FUND, from: op.from || '', to: op.to || '', year: String(op.year || ''), rate: op.rate != null ? String(op.rate) : '', note: op.note || '', err: '' }
      : { avType: type, date: btcToday, amount: '', support: AV.EURO_FUND, from: AV.EURO_FUND, to: '', year: String(Number(btcToday.slice(0, 4)) - 1), rate: '', note: '', err: '' });
    setModal({ open: true, type: 'av_op', data: op ? { editId: op.id } : null });
  };
  const handleAvOp = () => {
    const av = avAccount?.av;
    if (!av) return;
    const input = {
      type: form.avType, date: form.date, amount: toNum(form.amount), support: form.support, from: form.from, to: form.to,
      year: toNum(form.year), rate: String(form.rate ?? '').trim() === '' ? null : toNum(form.rate), note: form.note,
    };
    const editId = modal.data?.editId;
    const next = editId ? AV.updateOp(av, editId, input) : AV.addOp(av, input);
    if (!next) {
      setForm({ ...form, err: form.avType === 'arbitrage' ? 'Vérifie : deux supports différents, et pas plus que ce que contient le support de départ à cette date.'
        : form.avType === 'rachat' ? 'Vérifie la date et le montant : pas plus que ce que contient le support à cette date.'
          : 'Vérifie la date et le montant (supérieur à 0). Une correction ne doit pas rendre un support négatif.' });
      return;
    }
    saveAv(next);
    setModal({ open: false, type: '', data: null });
  };
  // Suppression annulable : l'annulation remet la ligne entière (journal et solde).
  const deleteAvOp = (op) => {
    const before = avAccount;
    const next = before?.av ? AV.removeOp(before.av, op.id) : null;
    if (!next) return;
    setSavingsAccounts(prev => prev.map(a => (a.id === before.id ? AV.withAv(a, next) : a)));
    clearTimeout(undoTimer.current);
    setUndo({ label: 'Opération supprimée', changes: [{ restore: () => setSavingsAccounts(cur => cur.map(a => (a.id === before.id ? before : a))) }], at: Date.now() });
    undoTimer.current = setTimeout(() => setUndo(null), 5000);
  };

  const handleArchiveHistory = (item) => {
    setHistory(history.map(h => h.id === item.id ? { ...h, isArchived: !h.isArchived } : h));
  };

  const handleForm = (e) => {
    e.preventDefault();
    // Modales à bouton dédié : la validation clavier (Entrée / « OK » mobile)
    // doit enregistrer au lieu d'être ignorée (form.amount y est vide).
    if (modal.type === 'portfolio') { handlePortfolioSave(); return; }
    if (modal.type === 'add_crypto' || modal.type === 'edit_crypto') { handleCryptoSave(); return; }
    if (modal.type === 'realestate') { handleRealEstateSave(); return; }
    if (modal.type === 'btc_plan') { handleBtcPlanSave(); return; }
    if (modal.type === 'btc_order') { handleBtcOrderSave(); return; }
    if (modal.type === 'dca_plan') { handleDcaPlanSave(); return; }
    if (modal.type === 'dca_order') { handleDcaOrderSave(); return; }
    if (modal.type === 'av_setup') { handleAvSetup(); return; }
    if (modal.type === 'av_op') { handleAvOp(); return; }
    if (modal.type === 'due_date') { handleDueSave(); return; }
    // Dépense du dashboard avec des échéances saisies → dépense PROGRAMMÉE : rien ne
    // sort avant le jour J, donc pas de montant global à valider ici.
    if (modal.type === 'exceptional' && cleanDueDraft().length) { handleScheduledSave(); return; }
    if (modal.type === 'rename_savings') {
      const name = (form.label || '').trim();
      if (name) setSavingsAccounts(savingsAccounts.map(a => a.id === modal.data.id ? { ...a, name } : a));
      setModal({ open: false, type: '', data: null });
      setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' });
      return;
    }
    if (modal.type === 'bank') {
      // Solde lu sur la banque aujourd'hui (peut être négatif ou nul) = nouveau point de départ.
      const amount = toNum(form.amount);
      if (isNaN(amount)) { setFormError('Indique le solde affiché par ta banque, par exemple 1 250,40.'); return; }
      const anchor = { date: todayISO(), at: Date.now(), amount, pending: totals.totalPending };
      // Les id restent stables : les virements déjà validés en avance gardent leur effet.
      const transfers = (form.transfers || bankTransfers).map((t, i) => ({ id: t.id, name: (t.name || '').trim() || `Virement ${i + 1}`, day: dayOf(t.day) || 1 }));
      setSavingsAccounts(bankAccount
        ? savingsAccounts.map(a => (a.id === bankAccount.id ? { ...a, anchor, transfers } : a))
        : [...savingsAccounts, { id: `bank-${Date.now()}`, kind: 'bank', name: 'Compte joint', anchor, transfers, received: {} }]);
      setModal({ open: false, type: '', data: null });
      setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' });
      return;
    }
    const val = toNum(form.amount);
    if (isNaN(val) || val <= 0) { setFormError('Indique un montant supérieur à 0, par exemple 84,90.'); return; }
    const sharedId = Date.now();

    if (modal.type === 'create_savings_account') {
      setSavingsAccounts([...savingsAccounts, { id: Date.now().toString(), name: form.label, balance: val }]);
    }
    else if (modal.type === 'create_personal_expense') {
      const editing = modal.data;
      if (editing) {
        setPersonalExpenses(personalExpenses.map(p => p.id === editing.id ? { ...p, label: form.label, amount: val } : p));
      } else {
        setPersonalExpenses([...personalExpenses, { id: Date.now(), label: form.label, amount: val, isPaid: false, comment: '' }]);
      }
    }
    else if (modal.type === 'edit_history') {
      const oldItem = modal.data;
      setHistory(history.map(h => h.id === oldItem.id ? { ...h, label: form.label, amount: val } : h));
      if (oldItem.type === 'payment') setExceptionalPaid(exceptionalPaid.map(p => p.id === oldItem.id ? { ...p, label: form.label, amount: val } : p));
      else if (oldItem.type === 'reimb') setReimbursements(reimbursements.map(r => r.id === oldItem.id ? { ...r, label: form.label, amount: val } : r));
    }
    else if (modal.type === 'pending') {
      // Avance existante sélectionnée → on cumule le montant, sinon nouvelle ligne.
      const existing = form.targetPending ? pending.find(p => p.id === form.targetPending) : null;
      if (existing) {
        setPending(pending.map(p => p.id === existing.id ? { ...p, amount: p.amount + val } : p));
        addEntry(sharedId, `Ajout avance: ${existing.label}`, val, 'advance');
      } else {
        setPending([{ id: sharedId, label: form.label, amount: val }, ...pending]);
        addEntry(sharedId, `Avance: ${form.label}`, val, 'advance');
      }
    }
    else if (modal.type === 'exceptional') {
      setExceptionalPaid([{ id: sharedId, label: form.label, amount: val, paidOn: todayISO() }, ...exceptionalPaid]);
      addEntry(sharedId, form.label, val, 'payment');
    }
    else if (modal.type === 'reimbursement') {
      setReimbursements([{ id: sharedId, label: form.label, amount: val, paidOn: todayISO() }, ...reimbursements]);
      addEntry(sharedId, form.label, val, 'reimb');
    }
    else if (modal.type === 'expense') {
      const editing = modal.data;
      const nowFixed = form.cat === 'fixed';
      const item = nowFixed
        ? { id: editing ? editing.id : sharedId, name: form.label, amount: val, ...(dayOf(form.day) ? { day: dayOf(form.day) } : {}) }
        : { id: editing ? editing.id : sharedId, name: form.label, amount: val, startDate: form.startDate || null };
      if (editing) {
        const wasFixed = fixedExpenses.some(x => x.id === editing.id);
        if (wasFixed === nowFixed) {
          if (nowFixed) setFixedExpenses(fixedExpenses.map(x => x.id === editing.id ? item : x));
          else setAnnualExpenses(annualExpenses.map(x => x.id === editing.id ? item : x));
        } else if (wasFixed) {
          setFixedExpenses(fixedExpenses.filter(x => x.id !== editing.id));
          setAnnualExpenses([...annualExpenses, item]);
        } else {
          setAnnualExpenses(annualExpenses.filter(x => x.id !== editing.id));
          setFixedExpenses([...fixedExpenses, item]);
        }
      } else if (nowFixed) {
        setFixedExpenses([...fixedExpenses, item]);
      } else {
        setAnnualExpenses([...annualExpenses, item]);
      }
    }
    else if (modal.type === 'repay_partial') {
      const debt = modal.data;
      if (val >= debt.amount) {
        setPending(pending.filter(p => p.id !== debt.id));
        addEntry(sharedId, `Remboursé: ${debt.label}`, debt.amount, 'reimb');
      } else {
        setPending(pending.map(p => p.id === debt.id ? { ...p, amount: p.amount - val } : p));
        addEntry(sharedId, `Partiel: ${debt.label}`, val, 'reimb');
      }
    }
    else if (modal.type === 'repay_savings_advance') {
      const debt = modal.data;
      if (val >= debt.amount) {
        setSavingsPending(savingsPending.filter(p => p.id !== debt.id));
        setSavingsAccounts(savingsAccounts.map(acc => {
          if (acc.id === debt.targetAccountId) return { ...acc, balance: acc.balance + debt.amount };
          return acc;
        }));
        addEntry(sharedId, `Remboursé Épargne: ${debt.label}`, debt.amount, 'reimb');
      } else {
        setSavingsPending(savingsPending.map(p => p.id === debt.id ? { ...p, amount: p.amount - val } : p));
        setSavingsAccounts(savingsAccounts.map(acc => {
          if (acc.id === debt.targetAccountId) return { ...acc, balance: acc.balance + val };
          return acc;
        }));
        addEntry(sharedId, `Partiel Épargne: ${debt.label}`, val, 'reimb');
      }
    }
    setModal({ open: false, type: '', data: null });
    setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' });
  };

  // --- RENDER ---
  if (session && loadError) return (
    <div className="min-h-screen bg-[#020202] text-white flex items-center justify-center p-6">
      <div role="alert" className="w-full max-w-sm bg-zinc-900/60 border border-red-500/30 rounded-tile p-8 space-y-5 text-center">
        <p className="text-lg font-black">Impossible de charger tes données</p>
        <p className="text-sm text-zinc-400 leading-snug">Vérifie ta connexion. Rien n'a été modifié ni enregistré : tes données sont intactes sur le serveur.</p>
        <button onClick={() => fetchData(session.user.id)} className="w-full min-h-[52px] rounded-chip bg-emerald-500 text-emerald-950 font-black">Réessayer</button>
        <button onClick={async () => { await supabase.auth.signOut(); clearAllStates(); }} className="w-full min-h-[44px] rounded-chip border border-white/10 text-zinc-300 font-bold text-sm">Se déconnecter</button>
      </div>
    </div>
  );

  // Chargement : la forme de la page apparaît tout de suite (titre, carte, graphe, actions, onglets).
  if (loading || (session && loadedFor !== session.user.id)) return (
    <div role="status" aria-label="Chargement de tes données" className="min-h-screen bg-[#020202] p-4 pt-8">
      <div className="max-w-md mx-auto space-y-6 animate-pulse motion-reduce:animate-none">
        <div className="h-3 w-28 rounded-full bg-zinc-800" />
        <div className="h-36 rounded-card bg-zinc-900 border border-white/5" />
        <div className="h-48 rounded-tile bg-zinc-900/60" />
        <div className="grid grid-cols-3 gap-3">
          <div className="h-24 rounded-tile bg-zinc-900" />
          <div className="h-24 rounded-tile bg-zinc-900" />
          <div className="h-24 rounded-tile bg-zinc-900" />
        </div>
      </div>
      <div className="fixed bottom-8 left-1/2 -translate-x-1/2 w-[95%] max-w-sm h-16 rounded-card bg-zinc-900/80 border border-white/10" />
    </div>
  );

  if (!session) return (
    <div className="min-h-screen bg-[#020202] text-white flex items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-8">
        <div className="text-center">
          <p className="text-zinc-400 text-xs font-bold uppercase tracking-[0.3em]">Connexion à Nexus</p>
        </div>
        <div className="bg-zinc-900/50 border border-white/10 rounded-card p-8 space-y-6 backdrop-blur-xl">
          <div className="flex gap-2 bg-black/50 p-1 rounded-chip">
            <button onClick={() => setAuthMode('login')} className={`flex-1 py-3 rounded-chip text-xs font-black uppercase transition-all ${authMode === 'login' ? 'bg-emerald-600 text-white' : 'text-zinc-500'}`}>Connexion</button>
            <button onClick={() => setAuthMode('signup')} className={`flex-1 py-3 rounded-chip text-xs font-black uppercase transition-all ${authMode === 'signup' ? 'bg-emerald-600 text-white' : 'text-zinc-500'}`}>Créer</button>
          </div>
          {authError && <div role="alert" className="bg-red-500/10 border border-red-500/20 p-4 rounded-chip text-red-400 text-xs font-bold text-center">{authError}</div>}
          {authInfo && <div role="status" className="bg-emerald-500/10 border border-emerald-500/20 p-4 rounded-chip text-emerald-300 text-xs font-semibold text-center leading-relaxed">{authInfo}</div>}
          <form onSubmit={handleAuth} className="space-y-4">
            <input type="email" required autoComplete="email" placeholder="Email" className="w-full bg-black/50 border border-white/10 rounded-chip p-5 outline-none focus:border-emerald-500 font-bold transition-all text-white" value={email} onChange={e => setEmail(e.target.value)} />
            <input type="password" required autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} placeholder="Mot de passe" className="w-full bg-black/50 border border-white/10 rounded-chip p-5 outline-none focus:border-emerald-500 font-bold transition-all text-white" value={password} onChange={e => setPassword(e.target.value)} />
            <button type="submit" className="w-full bg-white text-black py-5 rounded-tile font-black text-lg uppercase hover:scale-[1.02] transition-all">
              {authMode === 'login' ? 'Entrer' : 'S\'inscrire'}
            </button>
          </form>
          {authMode === 'login' && (
            <button type="button" onClick={handleForgot} className="w-full min-h-[44px] text-sm font-semibold text-zinc-400 hover:text-white">Mot de passe oublié ?</button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div
      className="min-h-screen bg-[#020202] text-white font-sans antialiased pb-32 px-6 pt-6 selection:bg-emerald-500/30 overflow-x-hidden select-none"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <div className="max-w-md mx-auto space-y-6">

        {/* Bandeau d'échec : fixé en haut (ne part pas au défilement), annoncé aux lecteurs d'écran */}
        <div aria-live="assertive" className="fixed top-0 inset-x-0 z-[150] px-4 pointer-events-none" style={{ paddingTop: 'max(12px, env(safe-area-inset-top))' }}>
          {saveError && (
            <div role="alert" className="pointer-events-auto max-w-md mx-auto bg-red-950/95 border border-red-500/40 text-red-200 text-xs font-bold rounded-chip pl-4 pr-2 py-2 flex items-center gap-3 shadow-2xl backdrop-blur">
              <span className="flex-1 leading-snug">⚠ Sauvegarde échouée. Tes dernières modifications ne sont pas encore enregistrées.</span>
              <button onClick={() => saveData()} className="shrink-0 min-h-[44px] px-4 rounded-chip bg-red-500 text-red-950 font-black">Réessayer</button>
            </div>
          )}
        </div>
        {/* Confirmation discrète après chaque sauvegarde réussie */}
        <div aria-live="polite" className={`fixed left-1/2 -translate-x-1/2 z-[140] text-[11px] font-bold text-emerald-400 bg-zinc-900/90 border border-emerald-500/20 rounded-full px-3 py-1.5 pointer-events-none transition-opacity duration-200 ${saveStatus === 'saved' && !saveError ? 'opacity-100' : 'opacity-0'}`} style={{ top: 'max(12px, env(safe-area-inset-top))' }}>
          {saveStatus === 'saved' && !saveError ? '✓ Enregistré' : ''}
        </div>

        {/* Nom de la page avec la pastille de sa couleur (7 onglets + Journal). */}
        <div className="flex items-center justify-between">
          <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-zinc-400">
            <span aria-hidden="true" className="w-2 h-2 rounded-full" style={{ background: tabColor(page) }} />
            {page.label}
          </p>
          <button onClick={openProfile} aria-label="Mon profil" className="ib-solo -mr-3 rounded-full text-zinc-400"><UserRound size={20} /></button>
        </div>


        {activeTab === 'dashboard' && (
          <div className="space-y-10 page-transition" style={pageStyle}>
            {/* CARTE CASH DISPO */}
            <div className="bg-zinc-900/40 border border-white/10 rounded-card p-6 relative overflow-hidden backdrop-blur-xl shadow-2xl neon-pulse">
              <div className="absolute -top-24 -right-24 w-64 h-64 bg-emerald-600/10 blur-[100px]" />
              <div className="flex justify-between items-start mb-4 relative z-10">
                <div className="min-w-0">
                  <p className="text-zinc-500 text-[11px] font-semibold uppercase tracking-widest mb-1">{bankView ? 'Solde du compte joint' : 'Cash Dispo'}</p>
                  {bankView ? (
                    <h2 className={`text-5xl font-black tracking-tighter italic ${bankView.balance < 0 ? 'text-red-400' : ''}`}><Swap v={bankView.balance}>{bankView.balance.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}€</Swap></h2>
                  ) : (
                    <h2 className="text-5xl font-black tracking-tighter italic"><Swap v={totals.realCash}>{totals.realCash.toLocaleString()}€</Swap></h2>
                  )}
                </div>
                <div className="bg-amber-500/10 border border-amber-500/30 rounded-chip px-4 py-2 text-right shadow-lg shadow-amber-500/5 shrink-0">
                  <p className="text-amber-500 text-[11px] font-semibold uppercase tracking-widest leading-none mb-1.5">Avances</p>
                  <p className="text-xl font-black italic text-amber-400 leading-none"><Swap v={totals.totalPending}>{totals.totalPending.toLocaleString()}€</Swap></p>
                </div>
              </div>
              {bankView ? (
                <div className="relative z-10 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="bg-black/30 rounded-chip px-4 py-3">
                      <p className="text-zinc-500 text-[11px] font-semibold uppercase tracking-widest mb-1">Cash Dispo</p>
                      <p className="text-xl font-black italic text-emerald-300"><Swap v={totals.realCash}>{totals.realCash.toLocaleString()}€</Swap></p>
                    </div>
                    <div className="bg-black/30 rounded-chip px-4 py-3">
                      <p className="text-zinc-500 text-[11px] font-semibold uppercase tracking-widest mb-1">Fin du mois</p>
                      <p className={`text-xl font-black italic ${bankView.endOfMonth < 0 ? 'text-red-400' : 'text-white'}`}>{Math.round(bankView.endOfMonth).toLocaleString()}€</p>
                    </div>
                  </div>
                  {bankView.upcoming.length > 0 && (
                    <details className="group">
                      <summary className="list-none cursor-pointer flex items-center justify-between text-xs font-semibold text-zinc-400 py-1">
                        <span>{bankView.upcoming.length} prélèvement{bankView.upcoming.length > 1 ? 's' : ''} d'ici la fin du mois</span>
                        <ChevronDown size={14} className="transition-transform group-open:rotate-180" />
                      </summary>
                      <ul className="mt-2 space-y-1.5">
                        {bankView.upcoming.map((u, i) => (
                          <li key={i} className="flex justify-between text-xs font-semibold">
                            <span className="text-zinc-400 truncate pr-3">{new Date(`${u.date}T12:00:00`).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })} · {u.label}</span>
                            <span className={`shrink-0 ${u.amount > 0 ? 'text-emerald-300' : 'text-red-300'}`}>{u.amount > 0 ? '+' : ''}{Math.round(u.amount).toLocaleString()}€</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <button type="button" onClick={openBank} className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 hover:text-white">Réglages · repartir du solde de la banque</button>
                </div>
              ) : (
                <button type="button" onClick={openBank} className="relative z-10 w-full py-3 rounded-tile border border-emerald-500/30 text-emerald-300 text-xs font-bold uppercase tracking-widest hover:bg-emerald-500/10">Suivre le solde du compte joint</button>
              )}
            </div>
            {(() => {
              const thisYear = new Date().getFullYear();
              const year = totals.projections[projYear] ? projYear : thisYear;
              const data = totals.projections[year];
              const nowIdx = year === thisYear ? new Date().getMonth() : -1;
              return (
            <div>
            <div className="flex gap-2 mb-3">
              {[thisYear, thisYear + 1].map(y => (
                <button key={y} onClick={() => setProjYear(y)} className={`px-4 py-2 rounded-full text-[11px] font-semibold uppercase tracking-widest border transition-all ${year === y ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300' : 'border-white/5 text-zinc-500'}`}>{y}</button>
              ))}
            </div>
            <div className="h-44 w-full relative z-10">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data}>
                  <defs>
                    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#10b981" stopOpacity={0.55} /><stop offset="95%" stopColor="#10b981" stopOpacity={0.10} /></linearGradient>
                    <linearGradient id="gNow" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#34d399" stopOpacity={1} /><stop offset="95%" stopColor="#2dd4bf" stopOpacity={0.45} /></linearGradient>
                    <linearGradient id="gNeg" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#f87171" stopOpacity={0.8} /><stop offset="95%" stopColor="#ef4444" stopOpacity={0.25} /></linearGradient>
                    <linearGradient id="gDue" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#fb7185" stopOpacity={1} /><stop offset="95%" stopColor="#e11d48" stopOpacity={0.75} /></linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#ffffff05" vertical={false} />
                  <XAxis dataKey="name" stroke="#3f3f46" fontSize={10} tickLine={false} axisLine={false} interval={0} padding={{ left: 10, right: 10 }}
                    tick={({ x, y, payload, index }) => (
                      <text x={x} y={y + 10} textAnchor="middle" fontSize={10} fontWeight={index === nowIdx ? 900 : 500} fill={index === nowIdx ? '#34d399' : '#71717a'}>{payload.value}</text>
                    )} />
                  <Tooltip content={<ProjectionTooltip />} cursor={{ fill: '#ffffff05' }} />
                  <Bar dataKey="solde" stackId="p" radius={[6, 6, 0, 0]}>
                    {data.map((d, i) => (
                      <Cell key={d.name} fill={d.solde < 0 ? 'url(#gNeg)' : i === nowIdx ? 'url(#gNow)' : 'url(#g)'} />
                    ))}
                  </Bar>
                  {/* Échéance datée : segment rouge empilé au-dessus du solde restant. */}
                  <Bar dataKey="due" stackId="p" radius={[6, 6, 0, 0]} fill="url(#gDue)" />
                </BarChart>
              </ResponsiveContainer>
            </div>
            </div>
              );
            })()}

            {/* QUICK ACTIONS */}
            <div className="grid grid-cols-3 gap-4">
              <button onClick={() => { setDueDraft([]); setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' }); setModal({ open: true, type: 'exceptional', data: null }); }} className="bg-zinc-900/50 border border-white/5 p-5 rounded-tile flex flex-col items-center transition-all">
                <ArrowUpRight size={22} className="mb-2 text-red-500" /><span className="text-[11px] font-semibold uppercase text-red-400 text-center tracking-tighter leading-tight">Dépenses</span>
              </button>
              <button onClick={() => setModal({ open: true, type: 'reimbursement' })} className="bg-emerald-500/10 border border-emerald-500/20 p-5 rounded-tile flex flex-col items-center transition-all">
                <ArrowDownLeft size={22} className="mb-2 text-emerald-500" /><span className="text-[11px] font-semibold uppercase text-emerald-400 text-center tracking-tighter leading-tight text-emerald-400">Recette</span>
              </button>
              <button onClick={() => { setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '', targetPending: '' }); setModal({ open: true, type: 'pending' }); }} className="bg-white text-black p-5 rounded-tile flex flex-col items-center transition-all">
                <Plus size={22} className="mb-2" /><span className="text-[11px] font-semibold uppercase text-center tracking-tighter leading-tight">Avance</span>
              </button>
            </div>

            {/* PRÉLÈVEMENTS PROGRAMMÉS */}
            {scheduledExpenses.length > 0 && (
              <section className="space-y-4">
                <div className="flex justify-between px-4 items-end">
                  <p className="text-[11px] font-semibold text-rose-400 uppercase tracking-[0.4em] leading-none">Prélèvements à venir</p>
                  <p className="text-xl font-black italic text-rose-400 leading-none">
                    {scheduledExpenses.reduce((a, e) => a + dueTotal(e), 0).toLocaleString()}€
                  </p>
                </div>
                <div className="space-y-2">
                  {scheduledExpenses.map(e => (
                    <div key={e.id} className="bg-zinc-900/30 border border-white/5 p-4 rounded-card flex justify-between items-center relative overflow-hidden">
                      <div className="absolute left-2 top-5 bottom-5 w-1 rounded-full bg-rose-500" />
                      <div className="flex items-center gap-4 min-w-0">
                        <div className="w-10 h-10 shrink-0 bg-rose-500/10 rounded-chip flex items-center justify-center text-rose-400"><CalendarClock size={18} /></div>
                        <div className="min-w-0">
                          <p className="text-sm font-black italic uppercase text-left truncate">{e.name}</p>
                          <p className="text-[11px] text-rose-400/80 font-semibold uppercase tracking-widest text-left">
                            {dueList(e).length > 1
                              ? `${dueList(e).length} prélèvements · dès ${new Date(dueList(e)[0].date).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })}`
                              : `Le ${new Date(dueList(e)[0].date).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })}`}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-col items-end shrink-0 pl-2">
                        <span className="text-xl font-black italic text-rose-400">{Math.round(dueTotal(e)).toLocaleString()}€</span>
                        <div className="flex gap-6">
                          <button aria-label="Modifier" onClick={() => { setForm({ label: e.name, amount: '', cat: 'fixed', targetAccount: '', startDate: '' }); setDueDraft(dueList(e).map((d, i) => ({ id: d.id ?? Date.now() + i, date: d.date, amount: String(d.amount ?? '') }))); setModal({ open: true, type: 'exceptional', data: e }); }} className="ib text-zinc-500 hover:text-white"><Pencil size={14} /></button>
                          <button onClick={() => commitWithUndo(`Prélèvement « ${e.name} » supprimé`, { annualExpenses: annualExpenses.filter(x => x.id !== e.id) })} aria-label={`Supprimer ${e.name}`} className="ib text-zinc-500 hover:text-red-500"><Trash2 size={14} /></button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* FLUX */}
            <section className="space-y-5">
              <h3 className="text-[11px] font-semibold text-zinc-500 uppercase tracking-[0.4em] px-4 flex justify-between">
                Flux
              </h3>
              <Reorder.Group axis="y" values={pending} onReorder={(newList) => setPending(newList)} className="space-y-4"><AnimatePresence initial={false}>
                {pending.length === 0 ? <p key="empty" className="text-center text-sm text-zinc-500 font-medium leading-relaxed py-6 px-6">Aucune avance en cours. Le bouton Avance en ajoute une.</p> :
                  pending.map(p => (
                    <DraggableItem key={p.id} value={p}>
                      <button onClick={() => setModal({ open: true, type: 'repay_partial', data: p })} className="w-full bg-zinc-900/30 border border-white/5 p-6 rounded-card flex justify-between items-center group relative overflow-hidden">
                        <div className="absolute left-2 top-5 bottom-5 w-1 rounded-full bg-amber-500" />
                        <div className="flex items-center gap-5 min-w-0">
                          <div className="w-12 h-12 bg-amber-500/10 rounded-chip flex items-center justify-center text-amber-500"><Coins size={22} /></div>
                          <div className="min-w-0"><p className="text-sm font-black italic uppercase text-left truncate">{p.label}</p><p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest text-left">Gérer l'avance</p></div>
                        </div>
                        <div className="flex items-center gap-4">
                          <span className="font-mono font-black text-amber-500 text-2xl">{Number(p.amount).toLocaleString()}€</span>
                          <DragHandle />
                        </div>
                      </button>
                    </DraggableItem>
                  ))}
              </AnimatePresence></Reorder.Group>
            </section>
          </div>
        )}

        {/* --- PAGE EPARGNE (MODIFIÉE CYAN + CORRECTIONS TEXTE) --- */}
        {/* ASSURANCE VIE : sous-page d'Épargne (journal du contrat, spec : src/assurancevie.js) */}
        {activeTab === 'savings' && savingsView === 'av' && avView && (() => {
          const { av, stats: s } = avView;
          const fmtD = (d) => (d ? d.split('-').reverse().join('/') : '—');
          const eur2 = (n) => `${(Number(n) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
          const year = Number(btcToday.slice(0, 4));
          const lastYear = year - 1;
          const askYield = !!av.openedOn && av.openedOn.slice(0, 4) <= String(lastYear) && btcToday.slice(5, 7) <= '03' && !s.years.some(r => r.year === lastYear);
          const t0 = av.openedOn ? Date.parse(av.openedOn) : null, t8 = s.eightYears ? Date.parse(s.eightYears) : null;
          const pct8 = t0 && t8 ? Math.min(100, Math.max(0, ((Date.parse(btcToday) - t0) / (t8 - t0)) * 100)) : 0;
          const gainPct = s.invested > 0 ? (s.gain / s.invested) * 100 : 0;
          const OP = {
            versement: ['Versement', 'text-emerald-400', '+'],
            interets: ['Rendement', 'text-cyan-300', '+'],
            arbitrage: ['Arbitrage', 'text-zinc-300', ''],
            rachat: ['Rachat', 'text-red-400', '−'],
          };
          const sorted = [...(av.ops || [])].sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));
          const byYear = [];
          sorted.forEach(o => {
            const y = o.date.slice(0, 4);
            const g = byYear[byYear.length - 1];
            if (g && g.year === y) g.ops.push(o); else byYear.push({ year: y, ops: [o] });
          });
          const supports = Object.entries(s.bySupport).sort((a, b) => b[1] - a[1]);
          return (
            <div className="space-y-8 page-transition" style={pageStyle}>
              <button onClick={() => setSavingsView('list')} className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-cyan-400 hover:text-cyan-300"><ArrowLeft size={16} /> Épargne</button>

              {/* HÉRO */}
              <div className="bg-gradient-to-br from-cyan-900/40 to-blue-600/10 border border-cyan-500/20 rounded-card p-8 relative overflow-hidden neon-pulse neon-pulse-cyan">
                <div className="relative z-10 space-y-6">
                  <div className="flex justify-between items-start gap-3">
                    <div className="min-w-0">
                      <p className="text-cyan-400 text-[11px] font-semibold uppercase tracking-widest mb-1 truncate">{avAccount.name} · BoursoBank Vie</p>
                      <h2 className="text-5xl font-black tracking-tighter italic text-cyan-100"><Swap v={s.total}>{eurFmt(s.total)}</Swap></h2>
                    </div>
                    <button aria-label="Réglages de l'assurance vie" onClick={openAvSetup} className="ib text-cyan-300 hover:text-white"><Settings size={20} /></button>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    {[['Versé net', eurFmt(s.invested), 'text-cyan-100'], ['Intérêts', `+${eurFmt(s.interest)}`, 'text-emerald-300'], ['Gain', `${gainPct >= 0 ? '+' : ''}${gainPct.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`, gainPct >= 0 ? 'text-emerald-300' : 'text-red-300']].map(([l, v, c]) => (
                      <div key={l} className="bg-black/30 rounded-chip p-3">
                        <p className="text-[11px] font-semibold uppercase text-cyan-400/80">{l}</p>
                        <p className={`text-base font-black italic ${c}`}>{v}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* ACTIONS */}
              <div className="grid grid-cols-2 gap-3">
                {[['versement', 'Versement', 'hover:text-emerald-400'], ['interets', 'Rendement', 'hover:text-cyan-300'], ['arbitrage', 'Arbitrage', 'hover:text-white'], ['rachat', 'Rachat', 'hover:text-red-400']].map(([k, l, h]) => (
                  <button key={k} onClick={() => openAvOp(k)} className={`bg-zinc-900 border border-white/10 py-3 px-2 min-h-[52px] rounded-chip text-[11px] font-semibold uppercase text-zinc-400 transition-colors flex items-center justify-center gap-1 ${h}`}><Plus size={14} /> {l}</button>
                ))}
              </div>

              {askYield && (
                <button onClick={() => openAvOp('interets')} className="w-full text-left bg-cyan-500/10 border border-cyan-500/30 rounded-tile p-5 space-y-1">
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-cyan-400">Rendement {lastYear}</p>
                  <p className="text-sm font-semibold text-cyan-50 leading-snug">BoursoBank crédite les intérêts de {lastYear} en janvier. Dès qu'ils apparaissent, touche ici pour les saisir.</p>
                </button>
              )}

              {/* ANTÉRIORITÉ FISCALE */}
              {av.openedOn && (
                <div className="bg-zinc-900/30 border border-white/5 rounded-card p-6 space-y-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-cyan-500/10 rounded-chip flex items-center justify-center text-cyan-400"><ShieldCheck size={20} /></div>
                    <div>
                      <p className="text-sm font-black italic uppercase text-zinc-200">{s.eightDone ? 'Contrat de plus de 8 ans' : `8 ans le ${fmtD(s.eightYears)}`}</p>
                      <p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest">Ouvert le {fmtD(av.openedOn)}</p>
                    </div>
                  </div>
                  <div className="h-2 bg-black/40 rounded-full overflow-hidden"><div className="h-full bg-cyan-500 rounded-full" style={{ width: `${pct8}%` }} /></div>
                  <p className="text-xs text-zinc-400 font-semibold leading-snug">{s.eightDone
                    ? 'Sur un rachat, les gains profitent d\'un abattement annuel de 4 600 € (9 200 € pour un couple marié ou pacsé) avant impôt.'
                    : 'Après 8 ans, les gains retirés profitent d\'un abattement annuel de 4 600 € (9 200 € pour un couple marié ou pacsé). Les versements gardent la date du contrat.'}</p>
                </div>
              )}

              {/* SIMULER UN RETRAIT (rien d'enregistré) */}
              {s.total > 0 && (() => {
                const typed = toNum(avSimAmount);
                const sim = AV.rachatSim(av, { amount: typed, date: btcToday, couple: avSimCouple });
                const row = (l, v, c = 'text-zinc-100', hint = '') => (
                  <div className="flex justify-between gap-3 text-sm font-semibold">
                    <span className="text-zinc-400">{l}{hint && <span className="block text-[11px] text-zinc-500">{hint}</span>}</span>
                    <span className={`shrink-0 ${c}`}>{v}</span>
                  </div>
                );
                return (
                  <div className="bg-zinc-900/30 border border-white/5 rounded-card p-6 space-y-4">
                    <p className="text-[11px] font-semibold uppercase tracking-widest text-cyan-400">Simuler un retrait</p>
                    <input type="text" inputMode="decimal" aria-label="Montant à retirer" placeholder={`Montant, jusqu'à ${eurFmt(s.total)}`} value={avSimAmount} onChange={e => setAvSimAmount(e.target.value)} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-cyan-500 text-white" />
                    {s.eightDone && (
                      <button type="button" onClick={() => setAvSimCouple(c => !c)} aria-pressed={avSimCouple} className={`w-full py-3 rounded-chip text-[11px] font-semibold uppercase border ${avSimCouple ? 'bg-cyan-500 border-cyan-500 text-black' : 'border-zinc-800 text-zinc-400'}`}>
                        {avSimCouple ? 'Couple marié ou pacsé : abattement 9 200 €' : 'Seul : abattement 4 600 € (toucher si marié ou pacsé)'}
                      </button>
                    )}
                    {typed > 0 && !sim && <p className="text-sm font-bold text-red-400">C'est plus que la valeur du contrat ({eurFmt(s.total)}).</p>}
                    {sim && (
                      <div className="space-y-3">
                        {row('Part de tes versements', eur2(sim.capital), 'text-zinc-100', 'Rendue sans impôt')}
                        {row('Part de gains', eur2(sim.gains), 'text-emerald-300', 'Seule partie imposable')}
                        {row('Frais BoursoBank', '0 €', 'text-zinc-100', 'Aucun frais de rachat')}
                        {row('Prélèvements sociaux', 'Déjà payés', 'text-zinc-100', '17,2 % pris chaque année sur les intérêts du fonds euros')}
                        {row('Impôt sur le revenu', `−${eur2(sim.tax)}`, sim.tax > 0 ? 'text-red-300' : 'text-zinc-100', sim.eight ? `Après 8 ans : abattement ${avSimCouple ? '9 200' : '4 600'} €, puis 7,5 %` : 'Avant 8 ans : 12,8 % des gains')}
                        <div className="border-t border-white/10 pt-3 flex justify-between items-baseline gap-3">
                          <span className="text-[11px] font-semibold uppercase text-cyan-400">Il te reste</span>
                          <span className="text-2xl font-black italic text-cyan-100">{eur2(sim.net)}</span>
                        </div>
                        <p className="text-xs text-zinc-400 font-semibold leading-snug">{sim.gains <= 0
                          ? 'Pas de gain dans ce retrait : rien à payer.'
                          : sim.refund > 0.005
                            ? `Au retrait, BoursoBank retient d'office ${eur2(sim.withheld)} (7,5 % des gains, sans abattement) : tu reçois ${eur2(sim.amount - sim.withheld)}, et les impôts te rendent ${eur2(sim.refund)} l'année suivante avec ta déclaration.`
                            : sim.eight
                              ? `Au retrait, BoursoBank retient ${eur2(sim.withheld)} ; le solde éventuel se règle avec ta déclaration.`
                              : `Au retrait, BoursoBank retient ces ${eur2(sim.withheld)} : c'est l'impôt définitif (sauf si tu choisis le barème à la déclaration, utile si ta tranche est à 0 ou 11 %).`}</p>
                        {sim.pre2017 && <p className="text-xs font-semibold text-amber-200 bg-amber-500/10 border border-amber-500/20 rounded-tile p-3 leading-snug">Contrat ouvert avant le 27/09/2017 : les gains des versements antérieurs suivent d'autres taux, non simulés ici.</p>}
                        <p className="text-[11px] text-zinc-500 font-semibold leading-snug">Retrait simulé aujourd'hui. L'abattement est annuel et commun à tous tes contrats ; le seuil de 150 000 € est calculé sur ce contrat seul.</p>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* SUPPORTS */}
              {supports.length > 0 && (
                <div className="bg-zinc-900/30 border border-white/5 rounded-card p-6 space-y-4">
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-cyan-400">Supports</p>
                  {supports.map(([name, amt]) => (
                    <div key={name} className="space-y-1.5">
                      <div className="flex justify-between gap-3 text-sm font-semibold"><span className="text-zinc-200 truncate">{name}</span><span className="text-zinc-100 shrink-0">{eurFmt(amt)}</span></div>
                      <div className="h-1.5 bg-black/40 rounded-full overflow-hidden"><div className="h-full bg-cyan-500/70 rounded-full" style={{ width: `${s.total > 0 ? (amt / s.total) * 100 : 0}%` }} /></div>
                    </div>
                  ))}
                  {supports.length > 1 && <p className="text-xs text-zinc-500 font-semibold leading-snug">Les unités de compte sont suivies au montant arbitré (pas de cours en direct).</p>}
                </div>
              )}

              {/* RENDEMENTS */}
              <div className="bg-zinc-900/30 border border-white/5 rounded-card p-6 space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-widest text-cyan-400">Rendements par année</p>
                {s.years.length ? s.years.slice().reverse().map(r => (
                  <div key={r.year} className="flex justify-between items-center text-sm font-semibold">
                    <span className="text-zinc-300">{r.year}{r.rate != null ? ` · ${r.rate.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %` : ''}</span>
                    <span className="text-emerald-300">+{eur2(r.interest)}</span>
                  </div>
                )) : <p className="text-xs text-zinc-400 font-semibold leading-snug">Aucun rendement saisi. Chaque janvier, ajoute les intérêts nets crédités avec « Rendement ».</p>}
              </div>

              {/* JOURNAL */}
              <div className="space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-widest text-cyan-400 pl-2">Journal du contrat</p>
                {byYear.length === 0 && <p className="text-sm text-zinc-400 font-semibold pl-2">Aucune opération. Ajoute ton premier versement avec « Versement ».</p>}
                {byYear.map((g, gi) => (
                  <details key={g.year} open={gi === 0} className="bg-zinc-900/30 border border-white/5 rounded-card overflow-hidden">
                    <summary className="flex justify-between items-center px-5 py-4 cursor-pointer text-sm font-black italic uppercase text-zinc-200">
                      <span>{g.year}</span>
                      <span className="text-[11px] not-italic font-semibold text-zinc-500">{g.ops.length} opération{g.ops.length > 1 ? 's' : ''}</span>
                    </summary>
                    <div className="px-5 pb-4 space-y-3">
                      {g.ops.map(o => {
                        const [lbl, color, sign] = OP[o.type] || ['Opération', 'text-zinc-300', ''];
                        const canDelete = !!AV.removeOp(av, o.id);
                        return (
                          <div key={o.id} className="flex items-center justify-between gap-3 border-t border-white/5 pt-3 first:border-0 first:pt-0">
                            <div className="min-w-0">
                              <p className="text-sm font-bold text-zinc-200">{lbl}{o.type === 'interets' ? ` ${o.year}` : ''}</p>
                              <p className="text-[11px] text-zinc-500 font-semibold truncate">{fmtD(o.date)} · {o.type === 'arbitrage' ? `${o.from} → ${o.to}` : o.support}{o.note ? ` · ${o.note}` : ''}</p>
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                              <span className={`text-sm font-black italic ${color}`}>{sign}{eur2(o.amount)}</span>
                              <button aria-label="Modifier l'opération" onClick={() => openAvOp(o.type, o)} className="ib text-zinc-500 hover:text-cyan-400"><Pencil size={13} /></button>
                              <button aria-label="Supprimer l'opération" disabled={!canDelete} title={canDelete ? 'Supprimer' : 'Une opération plus récente en dépend'} onClick={() => deleteAvOp(o)} className="ib text-zinc-500 hover:text-red-500 disabled:opacity-30"><Trash2 size={12} /></button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                ))}
              </div>
            </div>
          );
        })()}
        {activeTab === 'savings' && !(savingsView === 'av' && avView) && (
          <div className="space-y-10 page-transition" style={pageStyle}>
            {/* CARTE CYAN */}
            <div className="bg-gradient-to-br from-cyan-900/40 to-blue-600/10 border border-cyan-500/20 rounded-card p-9 relative overflow-hidden neon-pulse neon-pulse-cyan">
              <div className="flex justify-between items-center relative z-10">
                <div>
                  <p className="text-cyan-400 text-[11px] font-semibold uppercase tracking-widest mb-1">Épargne Totale</p>
                  <h2 className="text-5xl font-black tracking-tighter italic text-cyan-100"><Swap v={(savingsTotal + cryptoTotal)}>{(savingsTotal + cryptoTotal).toLocaleString()}€</Swap></h2>
                </div>
                <div className="w-14 h-14 bg-cyan-500 rounded-tile flex items-center justify-center text-black shadow-lg shadow-cyan-500/20"><PiggyBank size={28} /></div>
              </div>
            </div>

            {/* ACTIONS */}
            <div className="grid grid-cols-3 gap-3">
              <button onClick={() => setModal({ open: true, type: 'create_savings_account' })} className="bg-zinc-900 border border-white/10 py-3 px-2 min-h-[52px] leading-tight rounded-chip text-[11px] font-semibold uppercase text-zinc-400 hover:text-white transition-colors">Nouveau Compte</button>
              <button onClick={() => setModal({ open: true, type: 'savings_transaction' })} className="bg-zinc-900 border border-white/10 py-3 px-2 min-h-[52px] leading-tight rounded-chip text-[11px] font-semibold uppercase text-zinc-400 hover:text-emerald-400 transition-colors">Mouvement</button>
              <button onClick={() => { setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '', targetPending: '' }); setModal({ open: true, type: 'savings_advance' }); }} className="bg-zinc-900 border border-white/10 py-3 px-2 min-h-[52px] leading-tight rounded-chip text-[11px] font-semibold uppercase text-zinc-400 hover:text-amber-500 transition-colors">Créer Avance</button>
            </div>

            {/* LISTE COMPTES */}
            <Reorder.Group axis="y" values={savingsDisplay} onReorder={reorderSavings} className="space-y-4"><AnimatePresence initial={false}>
              {savingsDisplay.map(acc => acc === CRYPTO_ROW ? (
                /* Ligne Crypto : même thème que les comptes, réordonnable, mais lecture seule */
                <DraggableItem key="crypto-row" value={CRYPTO_ROW}>
                  <div onClick={() => goTab('crypto')} className="press bg-zinc-900/30 border border-white/5 p-4 rounded-card group relative overflow-hidden cursor-pointer">
                    <div className="absolute left-2 top-5 bottom-5 w-1 rounded-full bg-cyan-500" />
                    <div className="flex justify-between items-center">
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 bg-cyan-500/10 rounded-chip flex items-center justify-center text-cyan-400"><Bitcoin size={20} /></div>
                        <div>
                          <p className="text-sm font-black italic uppercase text-left text-zinc-200">Crypto</p>
                          <p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest text-left">Géré sur la page dédiée</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-4">
                        <span className="text-xl font-black italic text-cyan-500">{cryptoTotal.toLocaleString()}€</span>
                        <DragHandle />
                      </div>
                    </div>
                    {btcAsset && (() => {
                      // Même raccourci que « Mon DCA Bourse » sur la ligne PEA : libellé selon le conseil du moment.
                      const adv = btcView?.advice;
                      const label = !btcView ? 'Configurer mon Plan Bitcoin'
                        : adv?.sell?.eur > 0 ? `Prise de profit conseillée : ${eurFmt(adv.sell.eur)}`
                          : adv?.renfort?.amount > 0 ? `Renfort conseillé : ${eurFmt(adv.renfort.amount + (adv.zoneRes?.amount || 0))}`
                            : adv && !adv.dcaValidated && adv.dca > 0 ? `DCA du mois : ${eurFmt(adv.dca)}${adv.zone && adv.zone.id !== 'normal' ? ` · ${adv.zone.label}` : ''}`
                              : 'Mon Plan Bitcoin';
                      return (
                        <button onClick={(e) => { e.stopPropagation(); goTab('crypto'); setCryptoView(btcView ? 'btc' : 'list'); }} className="mt-3 w-full py-2.5 rounded-chip border border-orange-500/30 text-[11px] font-semibold uppercase text-orange-300 hover:bg-orange-500/10 flex items-center justify-center gap-1">
                          {label} <ChevronRight size={14} />
                        </button>
                      );
                    })()}
                  </div>
                </DraggableItem>
              ) : (
                <DraggableItem key={acc.id} value={acc}>
                  <div className="bg-zinc-900/30 border border-white/5 p-4 rounded-card group relative overflow-hidden">
                    <div className="absolute left-2 top-5 bottom-5 w-1 rounded-full bg-cyan-500" />
                    <div className="flex justify-between items-center">
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 bg-cyan-500/10 rounded-chip flex items-center justify-center text-cyan-400">
                          {acc.isPortfolio ? <LineChart size={20} /> : <Wallet size={20} />}
                        </div>
                        <div>
                          <p className="text-sm font-black italic uppercase text-left text-zinc-200">{acc.name}</p>
                          <p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest text-left">{acc.isPortfolio ? 'Portefeuille · parts' : 'Disponible'}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-4">
                        <div className="flex flex-col items-end">
                          <span className="text-xl font-black italic text-cyan-500">{accountValue(acc).toLocaleString()}€</span>
                          <div className="flex gap-6 items-center mt-0.5">
                            <button aria-label="Modifier" onClick={() => {
                              if (canHoldTitles(acc)) { openPortfolio(acc); }
                              else { setForm({ label: acc.name, amount: '', cat: 'fixed', targetAccount: '', startDate: '' }); setModal({ open: true, type: 'rename_savings', data: acc }); }
                            }} className="ib text-zinc-500 hover:text-cyan-400" title={canHoldTitles(acc) ? 'Gérer les parts' : 'Renommer le compte'}><Pencil size={13} /></button>
                            {acc.isPortfolio && <button aria-label="Rafraîchir la VL" onClick={() => fetchVLs(portfolioSymbols)} className="ib text-zinc-500 hover:text-white" title="Rafraîchir la VL"><RefreshCw size={12} className={vlLoading ? 'animate-spin' : ''} /></button>}
                            <button onClick={() => commitWithUndo(`Compte « ${acc.name} » supprimé`, { savingsAccounts: savingsAccounts.filter(a => a.id !== acc.id) })} aria-label={`Supprimer ${acc.name}`} className="ib text-zinc-500 hover:text-red-500"><Trash2 size={12} /></button>
                          </div>
                        </div>
                        <DragHandle />
                      </div>
                    </div>
                    {peaAccount && acc.id === peaAccount.id && (
                      <button onClick={() => goTab('bourse')} className="mt-3 w-full py-2.5 rounded-chip border border-lime-500/30 text-[11px] font-semibold uppercase text-lime-300 hover:bg-lime-500/10 flex items-center justify-center gap-1">
                        {dcaView?.pending ? `${dcaView.pending.tier.label} −${Math.round(dcaView.pending.dd * 100)} % : renfort conseillé` : dcaPlan ? 'Mon DCA Bourse' : 'Configurer mon DCA Bourse'} <ChevronRight size={14} />
                      </button>
                    )}
                    {avAccount && acc.id === avAccount.id && (
                      <button onClick={() => (avView ? setSavingsView('av') : openAvSetup())} className="mt-3 w-full py-2.5 rounded-chip border border-cyan-500/30 text-[11px] font-semibold uppercase text-cyan-300 hover:bg-cyan-500/10 flex items-center justify-center gap-1">
                        {avView ? 'Mon assurance vie' : 'Configurer mon assurance vie'} <ChevronRight size={14} />
                      </button>
                    )}
                    {acc.isPortfolio && ((acc.holdings || []).length > 0 || (Number(acc.cash) || 0) > 0) && (
                      <div className="mt-3 pt-3 border-t border-white/5 space-y-1.5">
                        {(acc.holdings || []).map(h => (
                          <div key={h.fundId} className="flex justify-between items-center gap-2 text-[11px]">
                            <span className="font-bold text-zinc-400 uppercase truncate">{fundName(h.fundId)}</span>
                            <span className="font-mono text-zinc-500 whitespace-nowrap shrink-0">
                              {Number(h.shares).toLocaleString('fr-FR', { maximumFractionDigits: 4 })} × {fundPrice(h) ? fundPrice(h).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'}€
                              <span className="text-cyan-500 font-black"> = {Math.round((Number(h.shares) || 0) * fundPrice(h)).toLocaleString()}€</span>
                            </span>
                          </div>
                        ))}
                        {(Number(acc.cash) || 0) > 0 && (
                          <div className="flex justify-between items-center text-[11px]">
                            <span className="font-bold text-zinc-400 uppercase">Liquidités</span>
                            <span className="font-mono text-cyan-500 font-black">{Math.round(Number(acc.cash) || 0).toLocaleString()}€</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </DraggableItem>
              ))}
            </AnimatePresence></Reorder.Group>

            {/* ACTIF NET IMMOBILIER — volontairement hors liste et tout en bas : l'Épargne
                Totale ci-dessus reste la « vraie » épargne disponible sur les comptes. */}
            {realEstate && reStats && (
              <section className="space-y-4 pt-4 border-t border-white/5">
                <h3 className="text-[11px] font-semibold text-violet-700 uppercase tracking-widest px-2">Patrimoine immobilier</h3>
                <div onClick={() => goTab('realestate')} className="press bg-zinc-900/30 border border-white/5 p-4 rounded-card flex justify-between items-center cursor-pointer relative overflow-hidden">
                  <div className="absolute left-2 top-5 bottom-5 w-1 rounded-full bg-violet-500" />
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 bg-violet-500/10 rounded-chip flex items-center justify-center text-violet-400"><Building2 size={20} /></div>
                    <div>
                      <p className="text-sm font-black italic uppercase text-left text-zinc-200">Actif net immobilier</p>
                      <p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest text-left">Net vendeur : valeur − restant dû − frais de vente</p>
                    </div>
                  </div>
                  <span className="text-xl font-black italic text-violet-300">{reStats.netAsset.toLocaleString()}€</span>
                </div>
                <div className="bg-violet-500/10 border border-violet-500/30 rounded-tile p-5 flex justify-between items-center shadow-lg shadow-violet-500/5 neon-pulse neon-pulse-amethyst">
                  <div className="relative z-10">
                    <p className="text-violet-300 text-[11px] font-semibold uppercase tracking-widest">Patrimoine total</p>
                    <p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest">Épargne + crypto + actif net immo</p>
                  </div>
                  <p className="text-2xl font-black italic text-violet-200 relative z-10">{(savingsTotal + cryptoTotal + reStats.netAsset).toLocaleString()}€</p>
                </div>
              </section>
            )}

            {/* AVANCE SUR EPARGNE (RENOMMÉ) */}
            {savingsPending.length > 0 && (
              <section className="space-y-4 pt-4 border-t border-white/5">
                <div className="bg-amber-500/10 border border-amber-500/30 rounded-tile p-5 flex justify-between items-center shadow-lg shadow-amber-500/5">
                  <p className="text-amber-500 text-[11px] font-semibold uppercase tracking-widest">Total Avances</p>
                  <p className="text-2xl font-black italic text-amber-400">{savingsPendingTotal.toLocaleString()}€</p>
                </div>
                <h3 className="text-[11px] font-semibold text-amber-700 uppercase tracking-widest px-2">Avance sur Épargne</h3>
                {savingsPending.map(p => {
                  const targetName = savingsAccounts.find(a => a.id === p.targetAccountId)?.name || 'Compte supprimé';
                  return (
                    <div key={p.id} onClick={() => { setForm({ amount: '' }); setModal({ open: true, type: 'repay_savings_advance', data: p }) }} className="press bg-zinc-900/30 border border-white/5 p-4 rounded-card flex justify-between items-center cursor-pointer relative overflow-hidden">
                      <div className="absolute left-2 top-5 bottom-5 w-1 rounded-full bg-amber-500" />
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 bg-amber-500/10 rounded-chip flex items-center justify-center text-amber-500"><Coins size={20} /></div>
                        <div>
                          <p className="text-sm font-black italic uppercase text-left text-amber-500">{p.label}</p>
                          <p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest text-left">Vers: {targetName}</p>
                        </div>
                      </div>
                      <span className="text-xl font-black italic text-amber-500">{Number(p.amount).toLocaleString()}€</span>
                    </div>
                  )
                })}
              </section>
            )}
          </div>
        )}

        {/* --- PAGE BITCOIN (sous-vue de Crypto : bilan, phase, graphe, journal) --- */}
        {activeTab === 'bourse' && (() => {
          const MN = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
          const mLabel = (m) => `${MN[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
          const dFmt = (d) => (d ? d.split('-').reverse().join('/') : '');
          const pct = (n, d = 1) => (n * 100).toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d });
          const shFmt = (n) => (Number(n) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 4 });
          if (!dcaView) {
            return (
              <div className="space-y-8 page-transition" style={pageStyle}>
                <div className="bg-gradient-to-br from-lime-900/40 to-emerald-700/10 border border-lime-500/20 rounded-card p-8 relative overflow-hidden neon-pulse neon-pulse-lime">
                  <div className="relative z-10 space-y-3">
                    <h2 className="text-3xl font-black tracking-tight italic text-lime-50">Mon DCA Bourse</h2>
                    <p className="text-sm font-semibold text-lime-100/80 leading-relaxed">Ton versement programmé sur Bourso Monde (MSCI World), suivi tout seul : chaque 11 du mois, l'ordre s'inscrit au prix réel. L'app te prévient quand le marché est en krach pour renforcer de ta poche. On ne vend jamais.</p>
                    <button onClick={openDcaPlan} className="w-full mt-2 py-4 rounded-chip bg-lime-500 text-black text-[11px] font-black uppercase tracking-widest flex items-center justify-center gap-2"><Settings size={16} /> Configurer mon DCA</button>
                  </div>
                </div>
              </div>
            );
          }
          const v = dcaView;
          const s = v.stats;
          const value = s.shares * v.vl;
          const gain = value - s.invested;
          const gainPct = s.invested > 0 ? gain / s.invested : null;
          const sign = (n) => (n > 0 ? '+' : n < 0 ? '−' : '');
          const cur = btcToday.slice(0, 7);
          const dcaNow = DP.dcaAt(v.plan, cur);
          const m0 = v.months[0];
          const o0 = m0?.orders.find(o => Number(o.parts?.dca) > 0);
          const ix = v.index;
          const dd = ix ? Number(ix.drawdown) || 0 : null;
          const done = v.plan.cycle?.done || [];
          const nextTier = ix ? DP.CRASH_TIERS.find(t => t.dd > dd && !done.includes(t.dd)) : null;
          const TIER_CLR = { 0.1: 'cyan', 0.2: 'blue', 0.3: 'violet' };
          const TIER_STYLE = { cyan: 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300', blue: 'bg-blue-500/10 border-blue-500/30 text-blue-300', violet: 'bg-violet-500/10 border-violet-500/30 text-violet-300' };
          const pend = v.pending;
          const orders = [...(v.plan.orders || [])].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
          const PART = { dca: ['DCA', 'text-lime-200 border-lime-500/30'], renfort: ['Renfort', 'text-blue-200 border-blue-500/30'], libre: ['Libre', 'text-zinc-200 border-white/15'] };
          // Graphe de la baisse depuis le plus haut (indice, depuis 2009).
          const ih = stockMarket?.index?.history || [];
          const iStep = Math.max(1, Math.ceil(ih.length / 400));
          const ddRows = ih.filter((h, i) => i % iStep === 0 || i === ih.length - 1).map(h => ({ d: h[0], dd: -Math.round(h[2] * 1000) / 10 }));
          // Graphe des achats sur la VL du fonds, depuis un mois avant le début du DCA.
          const fh = (stockMarket?.fund?.history || []).filter(h => h[0] >= `${v.plan.startMonth}-01` || h[0] >= orders.map(o => o.date).sort()[0]);
          const byDate = {};
          orders.forEach(o => { (byDate[o.date] ||= []).push(o); });
          const fStep = Math.max(1, Math.ceil(fh.length / 300));
          const buyRows = fh.filter((h, i) => i % fStep === 0 || i === fh.length - 1 || byDate[h[0]]).map(h => {
            const os = byDate[h[0]] || [];
            const e = os.reduce((t, o) => t + Number(o.eur), 0), sh = os.reduce((t, o) => t + Number(o.shares), 0);
            return { d: h[0], vl: h[1], buy: sh > 0 ? Math.round(e / sh * 100) / 100 : null };
          });
          const years = [...new Set(v.months.map(m => m.month.slice(0, 4)))];
          const ST = {
            tenu: ['✓ Tenu', 'text-lime-300 border-lime-500/30 bg-lime-500/10'],
            'sauté': ['Sauté', 'text-zinc-400 border-white/10'],
            'à venir': ['Le 11', 'text-cyan-300 border-cyan-500/30 bg-cyan-500/10'],
            'en attente': ['En attente', 'text-amber-300 border-amber-500/30 bg-amber-500/10'],
          };
          return (
            <div className="space-y-8 page-transition" style={pageStyle}>
              {/* BILAN */}
              <div className="bg-gradient-to-br from-lime-900/40 to-emerald-700/10 border border-lime-500/20 rounded-card p-7 relative overflow-hidden neon-pulse neon-pulse-lime">
                <div className="relative z-10 space-y-4">
                  <div className="flex justify-between items-start gap-3">
                    <div>
                      <p className="text-lime-400 text-[11px] font-semibold uppercase tracking-widest mb-1">Bourso Monde · MSCI World</p>
                      <h2 className="text-5xl font-black tracking-tighter italic text-lime-50"><Swap v={Math.round(value)}>{v.vl ? eurFmt(value) : '—'}</Swap></h2>
                      <p className={`text-sm font-black mt-1 ${gain >= 0 ? 'text-lime-300' : 'text-red-300'}`}>{v.vl && s.invested > 0 ? `${sign(gain)}${eurFmt(Math.abs(gain))} · ${sign(gain)}${pct(Math.abs(gainPct))} %` : 'Pas encore d\'achat'}</p>
                    </div>
                    <button onClick={openDcaPlan} aria-label="Réglages du DCA" className="ib text-lime-300/70 hover:text-lime-100"><Settings size={18} strokeWidth={2.5} /></button>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">Investi</p><p className="font-bold text-zinc-100">{eurFmt(s.invested)}</p></div>
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">DCA</p><p className="font-bold text-zinc-100">{eurFmt(dcaNow)} / mois</p></div>
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">Parts</p><p className="font-bold text-zinc-200">{shFmt(s.shares)}</p></div>
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">Prix moyen</p><p className="font-bold text-zinc-200">{s.pru > 0 ? `${s.pru.toLocaleString('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })} €` : '—'}</p>{v.vl > 0 && <p className="text-[11px] font-semibold text-zinc-400">VL du jour {v.vl.toLocaleString('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })} €</p>}</div>
                    <div className="col-span-2"><p className="text-[11px] font-semibold uppercase text-zinc-400">Frais</p><p className="font-bold text-zinc-200">{s.feesKnown > 0 ? `${s.fees.toLocaleString('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })} € · saisis sur ${s.feesKnown} ordre${s.feesKnown > 1 ? 's' : ''} sur ${orders.length}` : 'Non renseignés (souvent 0 € sur Bourso Monde)'}</p></div>
                  </div>
                </div>
              </div>

              {/* CE MOIS-CI */}
              <div className="bg-zinc-900/30 border border-lime-500/20 rounded-card p-6 space-y-4">
                <div className="flex justify-between items-center gap-3">
                  <p className="text-lime-400 text-[11px] font-semibold uppercase tracking-widest">Ce mois-ci</p>
                  {v.streak > 1 && <span className="px-2.5 py-1 rounded-full bg-lime-500/15 text-[11px] font-semibold text-lime-200">{v.streak} mois d'affilée</span>}
                </div>
                {m0?.status === 'tenu' && o0 ? (
                  <div className="space-y-1">
                    <p className="flex items-center gap-2 text-xl font-black italic text-lime-50"><Check size={18} strokeWidth={3} className="text-lime-300" /> DCA du {dFmt(o0.date)} enregistré</p>
                    <p className="text-sm font-semibold text-zinc-300">{eurFmt(o0.eur)} · {shFmt(o0.shares)} part{o0.shares >= 2 ? 's' : ''} à {Number(o0.price).toLocaleString('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })} €{o0.auto ? ' · ajouté automatiquement' : ''}</p>
                  </div>
                ) : m0?.status === 'à venir' ? (
                  <div className="space-y-1">
                    <p className="text-xl font-black italic text-lime-50">Ton DCA de {eurFmt(dcaNow)} passe le {DP.EXEC_DAY} {MN[Number(cur.slice(5)) - 1]}</p>
                    <p className="text-sm font-semibold text-zinc-400">Prélevé le 10, exécuté dans la nuit : l'ordre s'ajoutera ici tout seul, au prix réel.</p>
                  </div>
                ) : m0?.status === 'en attente' ? (
                  <div className="space-y-1">
                    <p className="text-xl font-black italic text-lime-50">DCA du {DP.EXEC_DAY} en attente de sa VL</p>
                    <p className="text-sm font-semibold text-zinc-400">Il s'inscrira dès que Boursorama publie la valeur du jour. Sinon, saisis-le avec « + Ordre ».</p>
                  </div>
                ) : m0?.status === 'sauté' ? (
                  <p className="text-sm font-semibold text-zinc-300">Mois sauté : pas de DCA enregistré en {mLabel(cur)}.</p>
                ) : null}
                {m0 && (m0.renfort > 0 || m0.libre > 0) && <p className="text-sm font-semibold text-zinc-300">+ {m0.renfort > 0 ? `${eurFmt(m0.renfort)} de renfort` : ''}{m0.renfort > 0 && m0.libre > 0 ? ' · ' : ''}{m0.libre > 0 ? `${eurFmt(m0.libre)} en plus` : ''} ce mois-ci, bien joué.</p>}

                {pend ? (
                  <div className={`rounded-tile p-5 space-y-3 border ${TIER_STYLE[TIER_CLR[pend.tier.dd]]}`}>
                    <p className="text-[11px] font-semibold uppercase tracking-widest">{pend.tier.label} · −{pct(pend.dd, 0)} %</p>
                    <p className="text-2xl font-black italic leading-tight text-zinc-50">Renforce de {eurFmt(pend.amount)}</p>
                    <p className="text-xs font-semibold text-zinc-300 leading-relaxed">Le MSCI World est {pct(pend.dd, 0)} % sous son plus haut du {dFmt(ix.athAt)}. Ces baisses ont toutes fini par être rattrapées : c'est là que le DCA fait sa performance. Ta stratégie dit d'ajouter {pend.tier.months} mois de DCA, de ta poche, en un ordre ponctuel sur Bourso Monde.</p>
                    <button onClick={() => openDcaOrder('renfort')} className="w-full py-3.5 rounded-chip bg-lime-500 text-black text-[11px] font-black uppercase tracking-widest">C'est fait : j'ai renforcé</button>
                    <button onClick={handleSkipTier} className="w-full py-2.5 rounded-chip border border-white/10 text-[11px] font-semibold uppercase text-zinc-300">Passer ce palier</button>
                  </div>
                ) : ix ? (
                  <p className="text-sm font-semibold text-zinc-400">Marché à −{pct(dd)} % de son plus haut : rien à faire, ton DCA tourne tout seul.</p>
                ) : null}

                {/* Invitation « si tu peux » : krach majeur (−30 %) qui dure, hors règles figées, sans renfort en attente */}
                {v.dip && !pend && (
                  v.dip.done ? (
                    <p className="text-sm font-semibold text-cyan-200">Achat en plus fait ce mois-ci : {eurFmt(v.dip.libre)}. Bravo.</p>
                  ) : (
                    <div className="rounded-tile p-5 space-y-3 border border-cyan-500/30 bg-cyan-500/10">
                      <p className="text-[11px] font-semibold uppercase tracking-widest text-cyan-300">Si tu peux · le krach dure</p>
                      <p className="text-2xl font-black italic leading-tight text-cyan-50">Ajoute {eurFmt(v.dip.amount - v.dip.libre)} en plus</p>
                      <p className="text-xs font-semibold text-zinc-300 leading-relaxed">Le MSCI World est à −{pct(v.dip.dd, 0)} % de son plus haut depuis plus de {v.dip.days} jours. Tes renforts sont faits ; si ton budget le permet, {v.dip.months} mois de DCA de ta poche en plus, sur Bourso Monde, profite de ces prix tant qu'ils durent. Facultatif, en dehors de tes règles.</p>
                      <button onClick={() => openDcaOrder('bonus')} className="w-full py-3.5 rounded-chip bg-cyan-500 text-black text-[11px] font-black uppercase tracking-widest">C'est fait : j'ai ajouté</button>
                    </div>
                  )
                )}

                <button onClick={() => openDcaOrder('libre')} className="w-full py-3 rounded-chip border border-white/10 text-[11px] font-semibold uppercase text-zinc-300 hover:bg-white/5">+ Ordre (renfort, achat en plus, ordre ancien)</button>
                {v.stale && v.plan.market?.at && <p className="text-[11px] font-semibold text-zinc-500">Données du {new Date(v.plan.market.at).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}</p>}
              </div>

              {/* PROJECTION : se projeter sur les années d'accumulation (rien n'est enregistré) */}
              {(() => {
                const histRate = DP.cagr(stockMarket?.index?.history || []);
                const monthly = String(projMonthly).trim() === '' ? dcaNow : Math.max(0, toNum(projMonthly) || 0);
                const rows = DP.projectDca({ value: value || s.invested, invested: s.invested, monthly, rate: projRate / 100, years: projYears, stepUp: projStep / 100, inflation: projReal ? 0.02 : 0 });
                const last = rows[rows.length - 1];
                const y0 = Number(btcToday.slice(0, 4));
                const shown = (r) => (projReal ? r.real : r.value);
                const defl = (r, x) => (projReal ? x * r.real / r.value : x);
                const chart = [{ y: y0, invested: Math.round(s.invested), gains: Math.max(0, Math.round((value || s.invested) - s.invested)) },
                  ...rows.map(r => ({ y: y0 + r.year, invested: Math.round(defl(r, r.invested)), gains: Math.max(0, Math.round(defl(r, r.gains))) }))];
                const overPaid = rows.find(r => r.gains > r.invested);
                const snowball = rows.find(r => r.yearGain > r.yearPaid);
                const marks = [10000, 50000, 100000, 250000, 500000, 1000000]
                  .map(t => ({ t, r: rows.find(r => r.value >= t) })).filter(x => x.r && x.t > (value || 0)).slice(0, 3);
                const presets = [[4, 'Prudent'], [8, 'Long terme'], ...(histRate ? [[Math.round(histRate * 1000) / 10, 'Depuis 2009']] : [])];
                const pctFmt = (n) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
                const slider = (label, val, out, min, max, step, set) => (
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-semibold"><span className="text-zinc-400">{label}</span><span className="text-zinc-100">{out}</span></div>
                    <input type="range" min={min} max={max} step={step} value={val} aria-label={label} onChange={e => set(Number(e.target.value))} className="w-full h-8 accent-lime-500 cursor-pointer" />
                  </div>
                );
                if (!last) return null;
                return (
                  <div className="bg-zinc-900/30 border border-lime-500/20 rounded-card p-6 space-y-5">
                    <p className="text-lime-400 text-[11px] font-semibold uppercase tracking-widest">Ta projection</p>
                    <div>
                      <p className="text-sm font-semibold text-zinc-400">Dans {projYears} ans, en {y0 + projYears}{projReal ? ", en euros d'aujourd'hui" : ''}</p>
                      <p className="text-4xl font-black italic tracking-tight text-lime-50"><Swap v={Math.round(shown(last))}>{eurFmt(shown(last))}</Swap></p>
                      <p className="text-sm font-semibold text-zinc-300">dont <span className="text-lime-300 font-black">{eurFmt(defl(last, last.gains))} de gains</span> pour {eurFmt(defl(last, last.invested))} versés</p>
                    </div>

                    <div data-no-swipe className="h-48 -ml-3 touch-none">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                          <XAxis dataKey="y" tick={{ fontSize: 11, fill: '#71717a' }} minTickGap={30} axisLine={false} tickLine={false} />
                          <YAxis tick={{ fontSize: 11, fill: '#71717a' }} tickFormatter={n => (n >= 1000 ? `${Math.round(n / 1000)}k` : n)} width={38} axisLine={false} tickLine={false} />
                          <Tooltip content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const r = payload[0].payload;
                            return (
                              <div className="bg-zinc-950/95 border border-white/10 rounded-chip px-3 py-2 text-xs font-semibold space-y-0.5">
                                <p className="text-zinc-400">{r.y}</p>
                                <p className="text-zinc-100">Valeur {eurFmt(r.invested + r.gains)}</p>
                                <p className="text-lime-700">Versé {eurFmt(r.invested)}</p>
                                <p className="text-lime-300">Gains {eurFmt(r.gains)}</p>
                              </div>
                            );
                          }} />
                          <Area type="monotone" dataKey="invested" stackId="v" stroke="#4d7c0f" fill="#4d7c0f" fillOpacity={0.55} isAnimationActive={false} />
                          <Area type="monotone" dataKey="gains" stackId="v" stroke="#a3e635" fill="#a3e635" fillOpacity={0.35} isAnimationActive={false} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-semibold text-zinc-400">
                      <span><span className="text-lime-700">■</span> ce que tu verses</span>
                      <span><span className="text-lime-300">■</span> ce que le marché ajoute</span>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Capital versé</p><p className="text-sm font-black text-zinc-100">{eurFmt(defl(last, last.invested))}</p></div>
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Gains</p><p className="text-sm font-black text-lime-300">{eurFmt(defl(last, last.gains))}</p></div>
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Part des gains</p><p className="text-sm font-black text-zinc-100">{last.value > 0 ? Math.round(last.gains / last.value * 100) : 0} % de la valeur</p></div>
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Chaque euro versé</p><p className="text-sm font-black text-zinc-100">devient {last.invested > 0 ? (last.value / last.invested).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) : '—'} €</p></div>
                    </div>

                    {(overPaid || snowball || marks.length > 0) && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold uppercase text-zinc-500">Les étapes</p>
                        {marks.map(({ t, r }) => <p key={t} className="text-sm font-semibold text-zinc-300"><span className="text-lime-300 font-black">{y0 + r.year}</span> · ton portefeuille dépasse {eurFmt(t)}</p>)}
                        {snowball && <p className="text-sm font-semibold text-zinc-300"><span className="text-lime-300 font-black">{y0 + snowball.year}</span> · boule de neige : le marché t'apporte plus en un an ({eurFmt(snowball.yearGain)}) que tu n'y verses ({eurFmt(snowball.yearPaid)})</p>}
                        {overPaid && <p className="text-sm font-semibold text-zinc-300"><span className="text-lime-300 font-black">{y0 + overPaid.year}</span> · tes gains dépassent tout ce que tu as versé</p>}
                      </div>
                    )}

                    <div data-no-swipe className="space-y-4 bg-black/30 rounded-tile p-4">
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-2">
                          {presets.map(([r, lbl]) => (
                            <button key={lbl} type="button" onClick={() => setProjRate(r)} className={`px-3 py-1.5 rounded-full border text-[11px] font-semibold ${projRate === r ? 'border-lime-500/50 bg-lime-500/15 text-lime-200' : 'border-white/10 text-zinc-400'}`}>{lbl} {pctFmt(r)} %</button>
                          ))}
                        </div>
                        {slider('Rendement annuel', projRate, `${pctFmt(projRate)} %`, 0, 15, 0.5, setProjRate)}
                      </div>
                      {slider('Durée', projYears, `${projYears} ans`, 1, 40, 1, setProjYears)}
                      {slider('Hausse du versement chaque année', projStep, `${projStep} %`, 0, 10, 1, setProjStep)}
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs font-semibold text-zinc-400">Versement mensuel</span>
                        <input type="text" inputMode="decimal" aria-label="Versement mensuel simulé" placeholder={String(dcaNow)} value={projMonthly} onChange={e => setProjMonthly(e.target.value)} className="w-28 bg-black/40 border border-white/10 rounded-chip px-3 py-2 font-bold text-right outline-none focus:border-lime-500 text-white" />
                      </div>
                      <button type="button" onClick={() => setProjReal(!projReal)} className={`w-full py-2.5 rounded-chip border text-[11px] font-semibold uppercase ${projReal ? 'border-lime-500/50 bg-lime-500/15 text-lime-200' : 'border-white/10 text-zinc-400'}`}>{projReal ? '✓ ' : ''}En euros d'aujourd'hui (inflation 2 %/an)</button>
                    </div>

                    <div className="space-y-1">
                      <div className="grid grid-cols-4 gap-2 text-[11px] font-semibold uppercase text-zinc-500 px-1"><span>Année</span><span className="text-right">Versé</span><span className="text-right">Valeur</span><span className="text-right">Gains</span></div>
                      {rows.filter(r => r.year % 5 === 0 || r.year === rows.length).map(r => (
                        <div key={r.year} className="grid grid-cols-4 gap-2 text-xs font-semibold px-1 py-1.5 border-t border-white/5">
                          <span className="text-zinc-300">{y0 + r.year}</span>
                          <span className="text-right text-zinc-400">{eurFmt(defl(r, r.invested))}</span>
                          <span className="text-right text-zinc-100">{eurFmt(shown(r))}</span>
                          <span className="text-right text-lime-300">{eurFmt(defl(r, r.gains))}</span>
                        </div>
                      ))}
                    </div>
                    <p className="text-[11px] font-semibold text-zinc-500 leading-snug">Simulation à rendement constant, avant fiscalité du PEA. La réalité ira par à-coups, krachs compris : c'est justement là que tes renforts travaillent. Rien n'est enregistré, joue avec les curseurs.</p>
                  </div>
                );
              })()}

              {/* LE MARCHÉ */}
              <div className="bg-zinc-900/30 border border-white/5 rounded-card p-6 space-y-5">
                <p className="text-lime-400 text-[11px] font-semibold uppercase tracking-widest">Le marché</p>
                {ix ? (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Baisse</p><p className="text-sm font-black text-zinc-100">−{pct(dd)} %</p></div>
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Indice</p><p className="text-sm font-black text-zinc-100">{Number(ix.price).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} €</p></div>
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Plus haut</p><p className="text-sm font-black text-zinc-100">{Number(ix.ath).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} €</p><p className="text-[11px] font-semibold text-zinc-500">{dFmt(ix.athAt)}</p></div>
                    </div>
                    {/* Règle des paliers : 0 → −40 %, repère du jour */}
                    <div className="space-y-2">
                      <div className="relative">
                        <div className="h-3 rounded-full overflow-hidden flex">
                          <div className="h-full bg-lime-500/70" style={{ width: '25%' }} />
                          <div className="h-full bg-cyan-500/70" style={{ width: '25%' }} />
                          <div className="h-full bg-blue-500/70" style={{ width: '25%' }} />
                          <div className="h-full bg-violet-500/70 flex-1" />
                        </div>
                        <div className="absolute -top-1 -bottom-1 w-1 -translate-x-1/2 rounded-full bg-zinc-50 shadow-[0_1px_4px_rgba(0,0,0,0.5)]" style={{ left: `${Math.min(100, dd / 0.4 * 100)}%` }} />
                      </div>
                      <div className="flex justify-between text-[11px] font-semibold text-zinc-500"><span>0 %</span><span>−10 %</span><span>−20 %</span><span>−30 %</span><span>−40 %</span></div>
                    </div>
                    <div className="space-y-1.5">
                      {DP.CRASH_TIERS.map(t => {
                        const reached = dd >= t.dd, isDone = done.includes(t.dd);
                        return (
                          <div key={t.dd} className={`px-3 py-2 rounded-chip border text-xs font-semibold ${reached ? TIER_STYLE[TIER_CLR[t.dd]] : 'border-white/5 text-zinc-400'}`}>
                            <div className="flex justify-between items-center gap-2">
                              <span>{t.label} · −{pct(t.dd, 0)} %</span>
                              <span className="text-right">{isDone ? '✓ fait ce cycle' : `+${t.months} mois de DCA`}</span>
                            </div>
                            <p className="text-[11px] opacity-80">indice sous {Math.round(ix.ath * (1 - t.dd)).toLocaleString('fr-FR')} €</p>
                          </div>
                        );
                      })}
                    </div>
                    {nextTier && <p className="text-sm font-semibold text-zinc-300">Prochain palier : {nextTier.label} à −{pct(nextTier.dd, 0)} %, encore {pct(nextTier.dd - dd, 0)} points de baisse.</p>}
                    {ddRows.length > 1 && (
                      <div data-no-swipe className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-zinc-500">La baisse depuis le plus haut, depuis 2009</p>
                        <div className="h-52 -ml-3 touch-none">
                          <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={ddRows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                              <XAxis dataKey="d" tick={{ fontSize: 11, fill: '#71717a' }} tickFormatter={d => d.slice(0, 4)} minTickGap={40} axisLine={false} tickLine={false} />
                              <YAxis tick={{ fontSize: 11, fill: '#71717a' }} tickFormatter={n => `${n} %`} width={44} axisLine={false} tickLine={false} domain={[-40, 0]} allowDataOverflow />
                              <Tooltip content={({ active, payload }) => {
                                if (!active || !payload?.length) return null;
                                const r = payload[0].payload;
                                return (
                                  <div className="bg-zinc-950/95 border border-white/10 rounded-chip px-3 py-2 text-xs font-semibold space-y-0.5">
                                    <p className="text-zinc-400">{dFmt(r.d)}</p>
                                    <p className="text-zinc-100">{r.dd === 0 ? 'Plus haut historique' : `${r.dd.toLocaleString('fr-FR')} % sous le plus haut`}</p>
                                  </div>
                                );
                              }} />
                              <ReferenceLine y={-10} stroke="#06b6d4" strokeDasharray="3 4" />
                              <ReferenceLine y={-20} stroke="#3b82f6" strokeDasharray="3 4" />
                              <ReferenceLine y={-30} stroke="#8b5cf6" strokeDasharray="3 4" />
                              <Area dataKey="dd" stroke="#a3e635" strokeWidth={1.5} fill="#a3e635" fillOpacity={0.15} isAnimationActive={false} />
                            </AreaChart>
                          </ResponsiveContainer>
                        </div>
                        <p className="text-[11px] font-semibold text-zinc-500">Lignes : −10 % correction, −20 % krach, −30 % krach majeur. Creux passés : 2011, 2015-16, 2018, 2020, 2022, 2025.</p>
                      </div>
                    )}
                    <details className="group bg-black/30 rounded-tile p-4">
                      <summary className="cursor-pointer list-none flex justify-between items-center text-[11px] font-semibold uppercase tracking-widest text-lime-300">Comment on calcule <ChevronRight size={14} className="transition-transform group-open:rotate-90" /></summary>
                      <div className="pt-3 space-y-2 text-xs font-semibold text-zinc-300 leading-relaxed">
                        <p><b className="text-zinc-100">Les données.</b> VL quotidiennes de Bourso Monde et cours de l'ETF Amundi MSCI World (CW8, en euros, depuis 2009), via Yahoo Finance, mis en cache 6 h. La valeur affichée de ton PEA reste celle de Boursorama, comme dans Épargne.</p>
                        <p><b className="text-zinc-100">La baisse</b> = 1 − cours du jour ÷ plus haut historique de l'indice.{ix ? ` Aujourd'hui : 1 − ${Number(ix.price).toLocaleString('fr-FR')} ÷ ${Number(ix.ath).toLocaleString('fr-FR')} = ${pct(dd)} %.` : ''}</p>
                        <p><b className="text-zinc-100">Les paliers.</b> −10 % : 1 mois de DCA en plus ; −20 % : 2 mois ; −30 % : 3 mois, de ta poche. Si plusieurs paliers sont franchis d'un coup, seul le plus profond est conseillé, et il compte pour les autres. Un nouveau plus haut les réarme.</p>
                        <p><b className="text-zinc-100">Pourquoi ces seuils.</b> Testés sur 150 départs de 5 ans et 90 de 10 ans depuis 2009 : chaque renfort a battu le fait de garder l'argent de côté, et −10 / −20 / −30 % a donné le meilleur résultat (≈ +540 € sur 10 ans pour 550 € de renforts, en médiane).</p>
                        <p className="text-zinc-500">Des repères tirés du passé, pas des prédictions. On ne vend jamais.</p>
                      </div>
                    </details>
                  </>
                ) : <p className="text-sm text-zinc-400 font-medium">Marché indisponible hors connexion.</p>}
              </div>

              {/* TES ACHATS SUR LA VL */}
              <div data-no-swipe className="bg-zinc-900/30 border border-white/5 rounded-card p-5 space-y-3">
                <p className="text-lime-400 text-[11px] font-semibold uppercase tracking-widest">Tes achats sur la VL</p>
                {buyRows.length > 1 ? (
                  <>
                    <div className="h-56 -ml-3 touch-none">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={buyRows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                          <XAxis dataKey="d" tick={{ fontSize: 11, fill: '#71717a' }} tickFormatter={d => `${d.slice(5, 7)}/${d.slice(2, 4)}`} minTickGap={40} axisLine={false} tickLine={false} />
                          <YAxis tick={{ fontSize: 11, fill: '#71717a' }} width={38} axisLine={false} tickLine={false} domain={['auto', 'auto']} />
                          <Tooltip content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const r = payload[0].payload;
                            return (
                              <div className="bg-zinc-950/95 border border-white/10 rounded-chip px-3 py-2 text-xs font-semibold space-y-0.5">
                                <p className="text-zinc-400">{dFmt(r.d)}</p>
                                <p className="text-zinc-100">VL {r.vl.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</p>
                                {r.buy != null && <p className="text-lime-300">Achat à {r.buy.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</p>}
                              </div>
                            );
                          }} />
                          {s.pru > 0 && <ReferenceLine y={Math.round(s.pru * 100) / 100} ifOverflow="extendDomain" stroke="#a3e635" strokeDasharray="5 4" label={{ value: 'Prix moyen', position: 'insideTopLeft', fill: '#a3e635', fontSize: 11 }} />}
                          <Line type="monotone" dataKey="vl" stroke="#e4e4e7" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                          <Line dataKey="buy" stroke="none" dot={{ r: 4, fill: '#a3e635', stroke: '#1a2e05', strokeWidth: 1 }} activeDot={false} isAnimationActive={false} connectNulls={false} />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-semibold text-zinc-400">
                      <span><span className="text-zinc-200">━</span> VL Bourso Monde</span>
                      <span><span className="text-lime-400">●</span> tes achats</span>
                      <span><span className="text-lime-400">- -</span> prix moyen</span>
                    </div>
                  </>
                ) : <p className="text-sm text-zinc-400 font-medium">Le graphe apparaît dès le premier achat (et en ligne).</p>}
              </div>

              {/* HISTORIQUE DU DCA */}
              <div className="space-y-3">
                <p className="text-lime-400 text-[11px] font-semibold uppercase tracking-widest pl-2">Historique du DCA</p>
                {years.map((y, yi) => {
                  const ms = v.months.filter(m => m.month.startsWith(y));
                  const kept = ms.filter(m => m.status === 'tenu').length;
                  return (
                    <details key={y} open={yi === 0} className="group bg-zinc-900/30 border border-white/5 rounded-tile">
                      <summary className="px-4 py-3 flex justify-between items-center gap-3 cursor-pointer list-none">
                        <span className="flex items-center gap-2"><ChevronRight size={14} className="text-zinc-500 transition-transform group-open:rotate-90" /><span className="text-sm font-bold text-zinc-200">{y}</span></span>
                        <span className="text-[11px] font-semibold text-zinc-400">{kept} / {ms.length} mois · {eurFmt(ms.reduce((t, m) => t + m.eur, 0))}</span>
                      </summary>
                      <div className="px-3 pb-3 space-y-1.5">
                        {ms.map(m => (
                          <div key={m.month} className="flex justify-between items-center gap-2 px-3 py-2 rounded-chip bg-black/20">
                            <span className="text-sm font-semibold text-zinc-200 capitalize w-20 shrink-0">{MN[Number(m.month.slice(5)) - 1]}</span>
                            <span className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold ${ST[m.status][1]}`}>{ST[m.status][0]}</span>
                            <span className="flex-1 text-right text-xs font-semibold text-zinc-300">{m.eur > 0 ? eurFmt(m.eur) : ''}{m.renfort > 0 ? ' · renfort' : ''}</span>
                            {m.status === 'sauté'
                              ? <button onClick={() => handleUnskip(m.month)} className="text-[11px] font-semibold uppercase text-lime-300 px-2">Réactiver</button>
                              : <button aria-label={`Saisir un ordre pour ${mLabel(m.month)}`} onClick={() => openDcaOrder('libre', m.month)} className="ib text-zinc-500 hover:text-lime-300"><Plus size={14} /></button>}
                          </div>
                        ))}
                      </div>
                    </details>
                  );
                })}
              </div>

              {/* JOURNAL */}
              <div className="space-y-3">
                <p className="text-lime-400 text-[11px] font-semibold uppercase tracking-widest pl-2">Journal des ordres</p>
                {orders.length === 0 ? (
                  <p className="text-sm text-zinc-400 font-medium pl-2">Aucun ordre pour l'instant : ton DCA s'inscrira tout seul le 11.</p>
                ) : (() => {
                  const groups = [];
                  orders.forEach(o => { const k = o.date.slice(0, 7); const g = groups[groups.length - 1]; if (g && g.k === k) g.list.push(o); else groups.push({ k, list: [o] }); });
                  return groups.map(g => (
                    <details key={g.k} className="group bg-zinc-900/30 border border-white/5 rounded-tile">
                      <summary className="px-4 py-3 flex justify-between items-center gap-3 cursor-pointer list-none">
                        <span className="flex items-center gap-2 min-w-0">
                          <ChevronRight size={14} className="text-zinc-500 shrink-0 transition-transform group-open:rotate-90" />
                          <span className="text-sm font-bold text-zinc-200 capitalize">{mLabel(g.k)}</span>
                          <span className="text-[11px] font-semibold text-zinc-500">{g.list.length} ordre{g.list.length > 1 ? 's' : ''}</span>
                        </span>
                        <span className="text-[11px] font-semibold text-zinc-200 shrink-0">{eurFmt(g.list.reduce((t, o) => t + Number(o.eur), 0))}</span>
                      </summary>
                      <div className="px-2 pb-2 space-y-2">
                        {g.list.map(o => (
                          <div key={o.id} className="bg-black/20 rounded-chip px-3 py-2.5 flex justify-between items-center gap-2">
                            <div className="min-w-0 space-y-1">
                              <p className="text-sm font-bold text-zinc-100">{eurFmt(o.eur)}{o.auto && <span className="ml-2 px-2 py-0.5 rounded-full border border-lime-500/30 text-[11px] font-semibold text-lime-300">auto</span>}</p>
                              <p className="text-[11px] font-semibold text-zinc-500">{dFmt(o.date)} · {shFmt(o.shares)} part{o.shares >= 2 ? 's' : ''} à {Number(o.price).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €{o.fee != null ? ` · frais ${Number(o.fee).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} €` : ''}{o.month !== o.date.slice(0, 7) ? ` · compte pour ${mLabel(o.month)}` : ''}</p>
                              <div className="flex flex-wrap gap-1.5">
                                {Object.entries(PART).filter(([k]) => Number(o.parts?.[k]) > 0).map(([k, [lbl, cls]]) => (
                                  <span key={k} className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold ${cls}`}>{lbl} {eurFmt(o.parts[k])}</span>
                                ))}
                              </div>
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                              <button aria-label="Modifier l'ordre" onClick={() => openEditDcaOrder(o)} className="ib text-zinc-500 hover:text-lime-300"><Pencil size={13} /></button>
                              <button aria-label="Supprimer l'ordre" onClick={() => deleteDcaOrder(o)} className="ib text-zinc-500 hover:text-red-500"><Trash2 size={13} /></button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </details>
                  ));
                })()}
              </div>
            </div>
          );
        })()}

        {activeTab === 'crypto' && cryptoView === 'btc' && btcAsset?.plan && btcView && (() => {
          const v = btcView;
          const s = v.stats;
          const price = v.market?.price || 0;
          const priced = price > 0;
          const reserve = Math.max(0, Number(v.plan.reserve) || 0);
          const value = s.qty * price;
          const gain = value + s.proceeds - s.invested;
          const latent = value - s.qty * s.pru;
          const pct = s.invested > 0 ? gain / s.invested : null;
          const all = v.plan.orders || [];
          const orders = [...all].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
          const hist = btcMarket?.history || [];
          const vd = hist.length ? verdict(all, hist) : null;
          const byDate = {};
          all.forEach(o => { if (Number(o.btc) > 0) (byDate[o.date] ||= []).push(o); });
          const unit = (xs) => xs.reduce((t, o) => t + Number(o.eur), 0) / xs.reduce((t, o) => t + Number(o.btc), 0);
          const step = Math.max(1, Math.ceil(hist.length / 400));
          const rows = hist
            .filter((h, i) => i % step === 0 || i === hist.length - 1 || byDate[h[0]])
            .map(h => {
              const os = byDate[h[0]] || [];
              const b = os.filter(o => o.side !== 'sell'), sl = os.filter(o => o.side === 'sell');
              return { d: h[0], close: Math.round(h[1]), zone: zoneFor(h[2])?.id ?? null, buy: b.length ? Math.round(unit(b)) : null, sell: sl.length ? Math.round(unit(sl)) : null };
            });
          const bands = [];
          rows.forEach(r => {
            const last = bands[bands.length - 1];
            if (last && last.zone === r.zone) last.x2 = r.d; else bands.push({ zone: r.zone, x1: r.d, x2: r.d });
          });
          const ZONE_FILL = { fond: '#8b5cf6', profondes: '#3b82f6', soldes: '#06b6d4', normal: '#10b981', cher: '#f59e0b', euphorie: '#ef4444' };
          const gaugePos = (m) => Math.min(100, Math.max(0, ((m - 0.4) / (2.2 - 0.4)) * 100));
          const KIND = { dca: 'DCA', renfort: 'Renfort', profit: 'Profit', libre: 'Libre' };
          const ath = v.plan.cycle?.ath || v.market?.ath;
          const fall = ath && price ? Math.round((1 - price / ath) * 100) : null;
          const sign = (n) => (n > 0 ? '+' : n < 0 ? '−' : '');
          const gainCls = gain >= 0 ? 'text-emerald-300' : 'text-red-300';
          return (
            <div className="space-y-8 page-transition" style={pageStyle}>
              <button onClick={() => setCryptoView('list')} className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-orange-400 hover:text-orange-300"><ArrowLeft size={16} /> Crypto</button>

              {/* BILAN */}
              <div className="bg-gradient-to-br from-orange-900/40 to-amber-600/10 border border-orange-500/20 rounded-card p-7 relative overflow-hidden neon-pulse neon-pulse-orange">
                <div className="relative z-10 space-y-4">
                  <div>
                    <p className="text-orange-400 text-[11px] font-semibold uppercase tracking-widest mb-1">Capital Bitcoin</p>
                    <h2 className="text-5xl font-black tracking-tighter italic text-orange-100"><Swap v={Math.round(value + reserve)}>{priced ? eurFmt(value + reserve) : '—'}</Swap></h2>
                    <p className="text-xs font-semibold text-orange-200/70 mt-1">{priced ? `BTC ${eurFmt(value)} + réserve ${eurFmt(reserve)} (${eurFmt(v.plan.reserveEur)} · ${eurFmt(v.plan.reserveEurc)} EURC)` : 'Cours indisponible — réessaie avec MAJ cours'}</p>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">Investi</p><p className="font-bold text-zinc-100">{eurFmt(s.invested)}</p></div>
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">Gain / perte</p><p className={`font-black ${gainCls}`}>{!priced ? '—' : <>{sign(gain)}{eurFmt(Math.abs(gain))}{pct != null && ` · ${sign(gain)}${Math.abs(pct * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`}</>}</p></div>
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">Latent</p><p className="font-bold text-zinc-200">{priced ? `${sign(latent)}${eurFmt(Math.abs(latent))}` : '—'}</p></div>
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">Réalisé</p><p className="font-bold text-zinc-200">{sign(s.realized)}{eurFmt(Math.abs(s.realized))}</p></div>
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">Détenu</p><p className="font-bold text-zinc-200">{btcFmt(s.qty)} BTC</p>{v.pockets && s.qty > 0 && <p className="text-[11px] font-semibold text-zinc-400">coffre {btcFmt(v.pockets.vault)} · active {btcFmt(v.pockets.active)}</p>}</div>
                    <div><p className="text-[11px] font-semibold uppercase text-zinc-400">PRU</p><p className="font-bold text-zinc-200">{s.pru > 0 ? eurFmt(s.pru) : '—'}</p>{s.pru > 0 && priced && <p className="text-[11px] font-semibold text-zinc-400">le cours vaut ×{(price / s.pru).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}</p>}</div>
                    <div className="col-span-2"><p className="text-[11px] font-semibold uppercase text-zinc-400">Frais Coinbase payés</p>{s.feesKnown > 0 ? <p className="font-bold text-zinc-200">{s.fees.toLocaleString('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })} €<span className="text-zinc-400 font-semibold"> · saisis sur {s.feesKnown} ordre{s.feesKnown > 1 ? 's' : ''} sur {all.filter(o => Number(o.btc) > 0).length}</span></p> : <p className="font-bold text-zinc-400">Non renseignés · à saisir ordre par ordre (crayon du journal)</p>}</div>
                  </div>
                </div>
              </div>

              {/* PHASE DE MARCHÉ : valeurs réelles, seuils en €, graphe cours vs moyenne 300 j, méthode */}
              {(() => {
                const m = v.market || {};
                const ma = m.ma ?? m.ma200 ?? null;
                const fmt2 = (n) => n.toLocaleString('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
                const zonesEur = ma ? [
                  { id: 'fond', label: 'Fond', range: `cours < ${eurFmt(ma * 0.6)}`, jauge: '< 0,6', action: '×2 + toute la réserve' },
                  { id: 'profondes', label: 'Profondes', range: `${eurFmt(ma * 0.6)} → ${eurFmt(ma * 0.7)}`, jauge: '0,6 → 0,7', action: '×2 + 15 % réserve' },
                  { id: 'soldes', label: 'Soldes', range: `${eurFmt(ma * 0.7)} → ${eurFmt(ma * 0.8)}`, jauge: '0,7 → 0,8', action: '×1,5 + 5 % réserve' },
                  { id: 'normal', label: 'Normal', range: `${eurFmt(ma * 0.8)} → ${eurFmt(ma * 1.3)}`, jauge: '0,8 → 1,3', action: 'DCA ×1' },
                  { id: 'cher', label: 'Cher', range: `${eurFmt(ma * 1.3)} → ${eurFmt(ma * 1.8)}`, jauge: '1,3 → 1,8', action: 'DCA ×0,5' },
                  { id: 'euphorie', label: 'Euphorie', range: `cours > ${eurFmt(ma * 1.8)}`, jauge: '≥ 1,8', action: 'pause DCA' },
                ] : [];
                const step2 = Math.max(1, Math.ceil(hist.length / 300));
                const phaseRows = hist
                  .filter((h, i) => h[2] && (i % step2 === 0 || i === hist.length - 1))
                  .map(h => {
                    const avg = h[1] / h[2];
                    return { d: h[0], close: Math.round(h[1]), ma: Math.round(avg), bot: Math.round(avg * 0.6), lo: Math.round(avg * 0.8), hi: Math.round(avg * 1.3), top: Math.round(avg * 1.8), mayer: h[2] };
                  });
                return (
                  <div className="bg-zinc-900/30 border border-white/5 rounded-card p-6 space-y-5">
                    <div className="flex justify-between items-center">
                      <p className="text-orange-400 text-[11px] font-semibold uppercase tracking-widest">Phase de marché</p>
                      {v.zone && <span className={`px-3 py-1 rounded-full border text-[11px] font-semibold uppercase tracking-widest ${BTC_ZONE_STYLE[v.zone.id]}`}>{v.zone.label}</span>}
                    </div>

                    {/* Valeurs réelles */}
                    <div className="grid grid-cols-3 gap-2">
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Cours</p><p className="text-sm font-black text-zinc-100">{m.price ? eurFmt(m.price) : '—'}</p></div>
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Moy. 300 j</p><p className="text-sm font-black text-orange-300">{ma ? eurFmt(ma) : '—'}</p></div>
                      <div className="bg-black/30 rounded-tile p-3"><p className="text-[11px] font-semibold uppercase text-zinc-500">Record</p><p className="text-sm font-black text-zinc-100">{ath ? eurFmt(ath) : '—'}</p>{fall != null && <p className="text-[11px] font-semibold text-zinc-500">−{fall} % · {m.athAt ? m.athAt.slice(5, 7) + '/' + m.athAt.slice(2, 4) : ''}</p>}</div>
                    </div>

                    {/* Jauge : un seul endroit pour la valeur du jour */}
                    {m.mayer != null && (
                      <div className="space-y-2">
                        <div className="relative">
                          <div className="h-3 rounded-full overflow-hidden flex">
                            <div className="h-full bg-violet-500/70" style={{ width: `${gaugePos(0.6)}%` }} />
                            <div className="h-full bg-blue-500/70" style={{ width: `${gaugePos(0.7) - gaugePos(0.6)}%` }} />
                            <div className="h-full bg-cyan-500/70" style={{ width: `${gaugePos(0.8) - gaugePos(0.7)}%` }} />
                            <div className="h-full bg-emerald-500/70" style={{ width: `${gaugePos(1.3) - gaugePos(0.8)}%` }} />
                            <div className="h-full bg-amber-500/70" style={{ width: `${gaugePos(1.8) - gaugePos(1.3)}%` }} />
                            <div className="h-full bg-red-500/70 flex-1" />
                          </div>
                          <div className="absolute -top-1 -bottom-1 w-1 -translate-x-1/2 rounded-full bg-zinc-50 shadow-[0_1px_4px_rgba(0,0,0,0.5)]" style={{ left: `${gaugePos(m.mayer)}%` }} />
                        </div>
                        <p className="text-sm font-bold text-zinc-100">Jauge {fmt2(m.mayer)} <span className="text-xs font-semibold text-zinc-400">· {m.mayer < 1 ? `${Math.round((1 - m.mayer) * 100)} % sous` : `${Math.round((m.mayer - 1) * 100)} % au-dessus de`} la moyenne 300 j</span></p>
                      </div>
                    )}

                    {/* Seuils traduits en euros aujourd'hui */}
                    {zonesEur.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold uppercase text-zinc-500">Les zones, en euros aujourd'hui</p>
                        {zonesEur.map(z => (
                          <div key={z.id} className={`flex justify-between items-center gap-2 px-3 py-2 rounded-chip border text-xs font-semibold ${v.zone?.id === z.id ? BTC_ZONE_STYLE[z.id] : 'border-white/5 text-zinc-400'}`}>
                            <span className="w-20 shrink-0">{z.label}</span>
                            <span className="flex-1 text-right">{z.range}</span>
                            <span className="w-28 shrink-0 text-right">{z.action}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {(v.next?.buy || v.next?.sell) && price > 0 && (
                      <div className="space-y-1">
                        <p className="text-[11px] font-semibold uppercase text-zinc-500">Prochains seuils</p>
                        {v.next.buy && <p className="text-sm font-semibold text-zinc-300">Renfort −{Math.round(v.next.buy.dd * 100)} % à {eurFmt(v.next.buy.price)} <span className="text-zinc-500">({Math.round((v.next.buy.price / price - 1) * 100)} %)</span></p>}
                        {v.next.sell && <p className="text-sm font-semibold text-zinc-300">Profit ×{v.next.sell.mult} PRU à {eurFmt(v.next.sell.price)} <span className="text-zinc-500">({v.next.sell.price >= price ? '+' : ''}{Math.round((v.next.sell.price / price - 1) * 100)} %{v.next.sell.price < price ? ', attend jauge ≥ 1,3' : ''})</span></p>}
                      </div>
                    )}

                    {/* Graphe : cours vs moyenne 300 j et limites des zones */}
                    {phaseRows.length > 1 ? (
                      <div data-no-swipe className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-zinc-500">Le cours face à sa moyenne 300 jours</p>
                        <div className="h-60 -ml-3 touch-none">
                          <ResponsiveContainer width="100%" height="100%">
                            <ComposedChart data={phaseRows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                              <XAxis dataKey="d" tick={{ fontSize: 11, fill: '#71717a' }} tickFormatter={d => `${d.slice(5, 7)}/${d.slice(2, 4)}`} minTickGap={40} axisLine={false} tickLine={false} />
                              <YAxis scale="log" domain={['dataMin', 'dataMax']} tick={{ fontSize: 11, fill: '#71717a' }} tickFormatter={n => `${Math.round(n / 1000)}k`} width={38} axisLine={false} tickLine={false} allowDataOverflow />
                              <Tooltip content={({ active, payload }) => {
                                if (!active || !payload?.length) return null;
                                const r = payload[0].payload;
                                const z = zoneFor(r.mayer);
                                return (
                                  <div className="bg-zinc-950/95 border border-white/10 rounded-chip px-3 py-2 text-xs font-semibold space-y-0.5">
                                    <p className="text-zinc-400">{r.d.split('-').reverse().join('/')}</p>
                                    <p className="text-zinc-100">Cours {eurFmt(r.close)}</p>
                                    <p className="text-orange-300">Moyenne 300 j {eurFmt(r.ma)}</p>
                                    <p className="text-zinc-300">Jauge {fmt2(r.mayer)}{z ? ` · ${z.label}` : ''}</p>
                                  </div>
                                );
                              }} />
                              <Line dataKey="top" stroke="#ef4444" strokeWidth={1} strokeDasharray="3 4" dot={false} isAnimationActive={false} />
                              <Line dataKey="hi" stroke="#f59e0b" strokeWidth={1} strokeDasharray="3 4" dot={false} isAnimationActive={false} />
                              <Line dataKey="lo" stroke="#06b6d4" strokeWidth={1} strokeDasharray="3 4" dot={false} isAnimationActive={false} />
                              <Line dataKey="bot" stroke="#8b5cf6" strokeWidth={1} strokeDasharray="3 4" dot={false} isAnimationActive={false} />
                              <Line dataKey="ma" stroke="#fb923c" strokeWidth={2} dot={false} isAnimationActive={false} />
                              <Line dataKey="close" stroke="#e4e4e7" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                            </ComposedChart>
                          </ResponsiveContainer>
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-semibold text-zinc-400">
                          <span><span className="text-zinc-200">━</span> cours</span>
                          <span><span className="text-orange-400">━</span> moyenne 300 j</span>
                          <span><span className="text-red-400">┅</span> ×1,8 Euphorie</span>
                          <span><span className="text-amber-400">┅</span> ×1,3 Cher</span>
                          <span><span className="text-cyan-400">┅</span> ×0,8 Soldes</span>
                          <span><span className="text-violet-400">┅</span> ×0,6 Fond</span>
                        </div>
                        <p className="text-[11px] font-semibold text-zinc-500">Échelle logarithmique : un même écart vertical = un même pourcentage. Sous la ligne bleue = Soldes, au-dessus de la rouge = Euphorie.</p>
                      </div>
                    ) : <p className="text-sm text-zinc-400 font-medium">Graphe indisponible hors connexion — réessaie avec MAJ cours.</p>}

                    {/* Méthode de calcul */}
                    <details className="group bg-black/30 rounded-tile p-4">
                      <summary className="cursor-pointer list-none flex justify-between items-center text-[11px] font-semibold uppercase tracking-widest text-orange-300">Comment on calcule <ChevronRight size={14} className="transition-transform group-open:rotate-90" /></summary>
                      <div className="pt-3 space-y-2 text-xs font-semibold text-zinc-300 leading-relaxed">
                        <p><b className="text-zinc-100">Les données.</b> Cours quotidiens BTC-EUR de Coinbase depuis 2015, récupérés à l'ouverture de l'app et avec « MAJ cours » (mis en cache 6 h côté serveur).</p>
                        <p><b className="text-zinc-100">Moyenne 300 jours.</b> La moyenne des 300 derniers cours de clôture (≈ 10 mois). Elle lisse les à-coups : c'est la tendance de fond du Bitcoin. On l'a préférée à la classique moyenne 200 jours : sur 100 scénarios de 5 et 7 ans depuis 2018, elle a donné de meilleurs résultats et de meilleurs pires cas.{ma ? ` Aujourd'hui : ${eurFmt(ma)}.` : ''}</p>
                        <p><b className="text-zinc-100">La jauge</b> = cours ÷ moyenne 300 jours (même principe que le « Mayer Multiple », qui utilise 200 jours).{m.mayer != null && m.price && ma ? ` Aujourd'hui : ${eurFmt(m.price)} ÷ ${eurFmt(ma)} = ${fmt2(m.mayer)}.` : ''} À 1, le cours est pile sur sa tendance ; à 0,72 il est 28 % en dessous ; à 2, il vaut le double.</p>
                        <p><b className="text-zinc-100">Les zones.</b> Sous 0,8 ce sont les soldes : DCA ×1,5 et 5 % de la réserve chaque mois. Sous 0,7, soldes profondes : DCA ×2 et 15 % de la réserve. Sous 0,6, c'est le fond (fin 2018, mars 2020, juin 2022) : DCA ×2 et toute la réserve. Au-dessus de 1,3 on lève le pied, au-delà de 1,8 pause. Les seuils sont figés dans l'app pour ne pas être changés sous le coup de l'émotion.</p>
                        <p><b className="text-zinc-100">La réserve</b> a deux poches : les euros des mois en pause (sur Coinbase) et l'EURC des ventes (à ×3 / ×5 / ×10 ton prix moyen, jauge ≥ 1,3, 1/3 de la part active). Un renfort puise d'abord l'EURC, puis les euros.</p>
                        <p><b className="text-zinc-100">Le plus haut historique</b> est le prix le plus élevé atteint en séance depuis 2015. Les paliers de renfort (−40 / −55 / −70 %) se mesurent depuis lui ; un nouveau record réarme les paliers.</p>
                        <p className="text-zinc-500">Ce sont des repères tirés du passé, pas des prédictions.</p>
                      </div>
                    </details>
                  </div>
                );
              })()}

              {/* GRAPHE : BIEN ACHETÉ / BIEN VENDU */}
              <div data-no-swipe className="bg-zinc-900/30 border border-white/5 rounded-card p-5 space-y-3">
                <p className="text-orange-400 text-[11px] font-semibold uppercase tracking-widest">Tes ordres sur le cours</p>
                {rows.length > 1 ? (
                  <>
                    <div className="h-64 -ml-3 touch-none">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                          {bands.filter(b => b.zone).map((b, i) => <ReferenceArea key={i} x1={b.x1} x2={b.x2} fill={ZONE_FILL[b.zone]} fillOpacity={0.1} stroke="none" ifOverflow="hidden" />)}
                          <XAxis dataKey="d" tick={{ fontSize: 11, fill: '#71717a' }} tickFormatter={d => `${d.slice(5, 7)}/${d.slice(2, 4)}`} minTickGap={40} axisLine={false} tickLine={false} />
                          <YAxis tick={{ fontSize: 11, fill: '#71717a' }} tickFormatter={n => `${Math.round(n / 1000)}k`} width={38} axisLine={false} tickLine={false} domain={['auto', 'auto']} />
                          <Tooltip content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const r = payload[0].payload;
                            return (
                              <div className="bg-zinc-950/95 border border-white/10 rounded-chip px-3 py-2 text-xs font-semibold space-y-0.5">
                                <p className="text-zinc-400">{r.d.split('-').reverse().join('/')}</p>
                                <p className="text-zinc-100">Cours {eurFmt(r.close)}</p>
                                {r.buy != null && <p className="text-emerald-300">Achat à {eurFmt(r.buy)}</p>}
                                {r.sell != null && <p className="text-red-300">Vente à {eurFmt(r.sell)}</p>}
                              </div>
                            );
                          }} />
                          {s.pru > 0 && <ReferenceLine y={Math.round(s.pru)} ifOverflow="extendDomain" stroke="#fb923c" strokeDasharray="5 4" label={{ value: 'PRU', position: 'insideTopLeft', fill: '#fb923c', fontSize: 11 }} />}
                          <Line type="monotone" dataKey="close" stroke="#e4e4e7" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                          <Line dataKey="buy" stroke="none" dot={{ r: 4, fill: '#22c55e', stroke: '#052e16', strokeWidth: 1 }} activeDot={false} isAnimationActive={false} connectNulls={false} />
                          <Line dataKey="sell" stroke="none" dot={{ r: 4, fill: '#ef4444', stroke: '#450a0a', strokeWidth: 1 }} activeDot={false} isAnimationActive={false} connectNulls={false} />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-semibold text-zinc-400">
                      <span><span className="text-emerald-400">●</span> achat</span>
                      <span><span className="text-red-400">●</span> vente</span>
                      <span><span className="text-orange-400">- -</span> PRU</span>
                      <span>fond : zone de la jauge</span>
                    </div>
                  </>
                ) : <p className="text-sm text-zinc-400 font-medium">Graphe indisponible hors connexion — réessaie avec MAJ cours.</p>}
                {vd && (vd.buyGap != null || vd.sellGap != null) && (
                  <div className="space-y-1 pt-1">
                    {vd.buyGap != null && <p className="text-sm font-bold text-zinc-200">{vd.buyGap <= 0 ? `✓ Tu as acheté en moyenne ${Math.abs(Math.round(vd.buyGap * 100))} % moins cher que le cours moyen de la période.` : `Tu as acheté en moyenne ${Math.round(vd.buyGap * 100)} % plus cher que le cours moyen de la période.`}</p>}
                    {vd.sellGap != null && <p className="text-sm font-bold text-zinc-200">{vd.sellGap >= 0 ? `✓ Tu as vendu en moyenne ${Math.round(vd.sellGap * 100)} % plus cher que le cours moyen.` : `Tu as vendu en moyenne ${Math.abs(Math.round(vd.sellGap * 100))} % moins cher que le cours moyen.`}</p>}
                  </div>
                )}
              </div>

              {/* HISTORIQUE MOIS PAR MOIS */}
              {(() => {
                const ms = v.months || [];
                if (!ms.length) return null;
                const MN = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
                const label = (m) => `${MN[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
                const ST = {
                  tenu: ['✓ Tenu', 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'],
                  partiel: ['Partiel', 'text-amber-300 border-amber-500/30 bg-amber-500/10'],
                  pause: ['⏸ Pause', 'text-cyan-300 border-cyan-500/30 bg-cyan-500/10'],
                  manque: ['À saisir', 'text-zinc-400 border-white/10'],
                  'en cours': ['En cours', 'text-orange-300 border-orange-500/30 bg-orange-500/10'],
                };
                const years = [...new Set(ms.map(m => m.month.slice(0, 4)))];
                const kept = ms.filter(m => m.status === 'tenu' || m.status === 'pause').length;
                const todo = ms.filter(m => m.status === 'manque').length;
                return (
                  <div className="space-y-3">
                    <div className="flex justify-between items-end gap-3">
                      <p className="text-orange-400 text-[11px] font-semibold uppercase tracking-widest">Historique du DCA</p>
                      <p className="text-[11px] font-semibold text-zinc-400">{kept} mois tenus{v.streak > 1 ? ` · ${v.streak} d'affilée` : ''}{todo ? ` · ${todo} à saisir` : ''}</p>
                    </div>
                    {!v.plan.startMonth && <p className="text-xs font-semibold text-zinc-500 leading-snug">Indique le début de ton DCA dans les réglages du plan (engrenage) pour reconstituer tout ton historique.</p>}
                    {years.map((y, yi) => {
                      const yms = ms.filter(m => m.month.startsWith(y));
                      const tot = yms.reduce((t, m) => t + m.buy, 0);
                      return (
                        <details key={y} open={yi === 0} className="bg-zinc-900/30 border border-white/5 rounded-tile">
                          <summary className="px-4 py-3 flex justify-between items-center cursor-pointer list-none">
                            <span className="font-black italic text-zinc-100">{y}</span>
                            <span className="text-[11px] font-semibold text-zinc-400">{eurFmt(tot)} investis · {yms.filter(m => m.status === 'tenu' || m.status === 'pause').length}/{yms.length} tenus</span>
                          </summary>
                          <div className="px-3 pb-3 space-y-2">
                            {yms.map(m => (
                              <div key={m.month} className="bg-black/30 border border-white/5 rounded-chip p-3 space-y-2">
                                <div className="flex justify-between items-center gap-2">
                                  <div className="min-w-0">
                                    <p className="text-sm font-bold text-zinc-200 capitalize">{label(m.month)}</p>
                                    <p className="text-[11px] font-semibold text-zinc-500">DCA prévu {eurFmt(m.planned)}{m.zone ? ` · ${BTC_ZONE_LABEL[m.zone] || m.zone}` : ''}</p>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold ${ST[m.status][1]}`}>{ST[m.status][0]}</span>
                                    <button aria-label={`Saisir un ordre pour ${label(m.month)}`} onClick={() => openBtcOrder(m.month === btcToday.slice(0, 7) ? 'dca' : 'libre', m.month)} className="ib text-orange-400"><Plus size={16} /></button>
                                  </div>
                                </div>
                                {m.orders.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {[['dca', 'DCA', 'text-orange-200 border-orange-500/30'], ['renfort', 'Renfort', 'text-amber-200 border-amber-500/30'], ['profit', 'Profit', 'text-emerald-200 border-emerald-500/30'], ['libre', 'Libre', 'text-zinc-300 border-white/15']]
                                      .filter(([k]) => m.parts[k] > 0).map(([k, lbl, cls]) => (
                                        <span key={k} className={`px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${cls}`}>{lbl} {eurFmt(m.parts[k])}</span>
                                      ))}
                                    {m.orders.map(o => (
                                      <button key={o.id} onClick={() => openEditOrder(o)} className="px-2.5 py-0.5 rounded-full border border-white/10 text-[11px] font-semibold text-zinc-400 flex items-center gap-1">
                                        <Pencil size={10} /> {o.date.slice(8)}/{o.date.slice(5, 7)} · {o.side === 'sell' ? '+' : ''}{eurFmt(o.eur)}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </details>
                      );
                    })}
                  </div>
                );
              })()}

              {/* JOURNAL */}
              <div className="space-y-3">
                <div className="flex justify-between items-center">
                  <p className="text-orange-400 text-[11px] font-semibold uppercase tracking-widest">Journal des ordres</p>
                  <button onClick={() => openBtcOrder('libre')} className="px-4 py-2 rounded-chip bg-orange-500/10 border border-orange-500/30 text-[11px] font-semibold uppercase text-orange-400 flex items-center gap-1"><Plus size={14} /> Ordre</button>
                </div>
                {orders.length === 0 ? (
                  <p className="text-center text-sm text-zinc-500 font-medium leading-relaxed py-6 px-6">Ton premier achat apparaîtra ici. Touche + Ordre, ou « C'est fait » sur la carte du plan.</p>
                ) : (() => {
                  // Regroupé par mois (le plus récent en haut), fermé par défaut : on déroule au clic.
                  const MN = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
                  const groups = [];
                  orders.forEach(o => { const k = o.date.slice(0, 7); const g = groups[groups.length - 1]; if (g && g.k === k) g.list.push(o); else groups.push({ k, list: [o] }); });
                  const row = (o) => {
                    const pause = !(Number(o.btc) > 0);
                    const canDelete = !!removeOrder(migratePlan(btcAsset.plan), o.id);
                    return (
                      <div key={o.id} className="bg-zinc-900/30 border border-white/5 p-4 rounded-tile flex justify-between items-center gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-zinc-200">
                            <span className={o.side === 'sell' ? 'text-red-300' : 'text-emerald-300'}>{pause ? (o.month ? 'Pause' : 'Palier noté') : o.side === 'sell' ? 'Vente' : 'Achat'}</span>
                            <span className="text-zinc-500"> · {pause ? 'DCA' : Object.entries(o.parts || {}).filter(([, x]) => x > 0).map(([k, x]) => `${KIND[k]}${(o.parts.libre > 0 || Object.values(o.parts).filter(y => y > 0).length > 1) ? ` ${eurFmt(x)}` : ''}${k === 'renfort' && o.tiers?.length ? ` −${o.tiers.map(d => Math.round(d * 100)).join('/')} %` : ''}${k === 'profit' && o.mults?.length ? ` ×${o.mults.join('/')}` : ''}`).join(' + ')}</span>
                          </p>
                          <p className="text-[11px] font-mono text-zinc-500">{o.date.split('-').reverse().join('/')}{!pause && ` · ${btcFmt(o.btc)} BTC · ${eurFmt(o.eur / o.btc)}/BTC`}{orderFee(o) != null && ` · frais ${orderFee(o).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} €`}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className={`font-black italic ${o.side === 'sell' ? 'text-red-300' : 'text-zinc-100'}`}>{o.side === 'sell' ? '+' : '−'}{eurFmt(o.eur)}</span>
                          <button aria-label="Modifier l'ordre" onClick={() => openEditOrder(o)} className="ib text-zinc-500 hover:text-orange-400"><Pencil size={13} /></button>
                          {canDelete && <button aria-label="Supprimer l'ordre" onClick={() => deleteBtcOrder(o)} className="ib text-zinc-500 hover:text-red-500"><Trash2 size={13} /></button>}
                        </div>
                      </div>
                    );
                  };
                  return groups.map(g => {
                    const buy = g.list.filter(o => o.side !== 'sell').reduce((t, o) => t + Number(o.eur), 0);
                    const sell = g.list.filter(o => o.side === 'sell').reduce((t, o) => t + Number(o.eur), 0);
                    return (
                      <details key={g.k} className="group bg-zinc-900/30 border border-white/5 rounded-tile">
                        <summary className="px-4 py-3 flex justify-between items-center gap-3 cursor-pointer list-none">
                          <span className="flex items-center gap-2 min-w-0">
                            <ChevronRight size={14} className="text-zinc-500 shrink-0 transition-transform group-open:rotate-90" />
                            <span className="text-sm font-bold text-zinc-200 capitalize">{MN[Number(g.k.slice(5)) - 1]} {g.k.slice(0, 4)}</span>
                            <span className="text-[11px] font-semibold text-zinc-500">{g.list.length} ordre{g.list.length > 1 ? 's' : ''}</span>
                          </span>
                          <span className="text-[11px] font-semibold text-right shrink-0">
                            {buy > 0 && <span className="text-zinc-200">−{eurFmt(buy)}</span>}
                            {sell > 0 && <span className="text-red-300">{buy > 0 ? ' · ' : ''}+{eurFmt(sell)}</span>}
                            {buy === 0 && sell === 0 && <span className="text-zinc-500">pause</span>}
                          </span>
                        </summary>
                        <div className="px-2 pb-2 space-y-2">{g.list.map(row)}</div>
                      </details>
                    );
                  });
                })()}
              </div>
            </div>
          );
        })()}

        {/* --- PAGE CRYPTO --- */}
        {activeTab === 'crypto' && !(cryptoView === 'btc' && btcAsset?.plan && btcView) && (
          <div className="space-y-10 page-transition" style={pageStyle}>
            {/* CARTE ORANGE BITCOIN */}
            <div className="bg-gradient-to-br from-orange-900/40 to-amber-600/10 border border-orange-500/20 rounded-card p-9 relative overflow-hidden neon-pulse neon-pulse-orange">
              <div className="flex justify-between items-center relative z-10">
                <div>
                  <p className="text-orange-400 text-[11px] font-semibold uppercase tracking-widest mb-1">Portefeuille Crypto</p>
                  <h2 className="text-5xl font-black tracking-tighter italic text-orange-100"><Swap v={cryptoTotal}>{cryptoTotal.toLocaleString()}€</Swap></h2>
                </div>
                <div className="w-14 h-14 bg-orange-500 rounded-tile flex items-center justify-center text-black shadow-lg shadow-orange-500/30"><Bitcoin size={28} strokeWidth={2.5} /></div>
              </div>
            </div>

            {/* ACTIONS */}
            <div className="grid grid-cols-2 gap-3">
              <button onClick={openAddCrypto} className="bg-orange-500/10 border border-orange-500/30 py-4 rounded-chip text-[11px] font-semibold uppercase text-orange-400 hover:text-orange-300 transition-colors flex items-center justify-center gap-2"><Plus size={16} /> Ajouter</button>
              <button onClick={() => { fetchCryptoPrices(cryptoAssets.map(a => a.sym)); if (btcAsset) fetchBtcMarket(); }} className="bg-zinc-900 border border-white/10 py-4 rounded-chip text-[11px] font-semibold uppercase text-zinc-400 hover:text-white transition-colors flex items-center justify-center gap-2"><RefreshCw size={14} className={cryptoLoading ? 'animate-spin' : ''} /> MAJ cours</button>
            </div>

            {/* PLAN BITCOIN (règles figées : src/btcplan.js) */}
            {!btcAsset ? (
              <div className="bg-zinc-900/30 border border-orange-500/20 rounded-card p-6 space-y-2">
                <p className="text-orange-400 text-[11px] font-semibold uppercase tracking-widest">Plan Bitcoin</p>
                <p className="text-sm text-zinc-400 font-medium">Ajoute d'abord ta ligne Bitcoin (bouton Ajouter).</p>
              </div>
            ) : !btcAsset.plan ? (
              <button onClick={openBtcPlan} className="w-full bg-orange-500/10 border border-orange-500/30 py-5 rounded-tile text-sm font-semibold uppercase text-orange-400 hover:text-orange-300 transition-colors flex items-center justify-center gap-2"><Settings size={16} /> Configurer mon plan Bitcoin</button>
            ) : (
              <div className="bg-zinc-900/30 border border-orange-500/20 rounded-card p-6 space-y-5 relative">
                <div className="flex justify-between items-center">
                  <p className="text-orange-400 text-[11px] font-semibold uppercase tracking-widest">Plan Bitcoin</p>
                  <button onClick={openBtcPlan} aria-label="Réglages du plan" className="ib text-orange-300/60 hover:text-orange-200"><Settings size={16} strokeWidth={2.5} /></button>
                </div>
                {!btcView?.market ? (
                  <p className="text-sm text-zinc-400 font-medium">Marché indisponible — réessaie avec MAJ cours.</p>
                ) : (() => {
                  const v = btcView;
                  const price = v.market.price;
                  const a = v.advice;
                  const ath = v.plan.cycle?.ath || v.market.ath;
                  const fall = ath ? Math.round((1 - price / ath) * 100) : null;
                  const below = v.market.mayer != null ? Math.round((1 - v.market.mayer) * 100) : null;
                  const zid = v.zone?.id;
                  const r = a.renfort;
                  const zr = a.zoneRes || { amount: 0, pct: 0 };
                  const story = zid === 'fond' && zr.amount > 0
                    ? `Le Bitcoin est ${below} % sous sa tendance de fond : c'est le fond de cycle, le moment le plus rare (fin 2018, mars 2020, juin 2022). Toute ta réserve a été mise de côté pour ce jour-là. Ta stratégie dit : tout dedans.`
                    : r.amount > 0 && !r.fromReserve
                    ? `Le Bitcoin est ${fall} % sous son record. Ces prix-là ne durent jamais : c'est maintenant que ton prix moyen se construit. Si ton budget le permet, ajoute ${eurFmt(r.amount)} à ton DCA — c'est ce que ta stratégie prévoit pour ce moment.`
                    : r.amount > 0
                      ? `Le Bitcoin est ${fall} % sous son record. Ta réserve existe exactement pour ce moment : c'est l'argent mis de côté quand c'était cher. Ta stratégie dit de l'engager maintenant.`
                      : zid === 'profondes'
                        ? `Le Bitcoin est ${below} % sous sa tendance de fond : soldes profondes. Ces mois-là ont fait la performance de tous les cycles passés — ton DCA double et ta réserve entre en jeu.`
                      : zid === 'soldes'
                        ? `Le Bitcoin est ${below} % sous sa tendance de fond : ce sont les soldes. C'est dans ces mois-là que les investisseurs patients font leur rendement — ton DCA passe à ×1,5 et ta réserve commence à travailler.`
                        : zid === 'cher'
                          ? `Le marché chauffe : on lève le pied. ${eurFmt(a.toReserve)} partent dans ta réserve, ils serviront à la prochaine baisse.`
                          : zid === 'euphorie'
                            ? `Euphorie : le marché s'emballe. Pas d'achat ce mois-ci — tes ${eurFmt(v.plan.dcaBase)} vont en réserve. Tu les utiliseras quand les autres paniqueront.`
                            : 'Marché dans sa tendance. Rien à deviner : la régularité est ta meilleure arme.';
                  const title = zid === 'fond' && zr.amount > 0 ? 'Fond de cycle' : r.amount > 0 ? 'Moment rare' : zid === 'profondes' ? 'Soldes profondes' : zid === 'soldes' ? 'C\'est les soldes' : zid === 'cher' ? 'Le marché chauffe' : zid === 'euphorie' ? 'Euphorie' : 'Ton DCA du mois';
                  const showBuy = a.buyTotal > 0 || (!a.dcaValidated && a.planned === 0);
                  return (
                    <>
                      <div className="flex items-center gap-3 flex-wrap">
                        {v.zone
                          ? <span className={`px-3 py-1 rounded-full border text-[11px] font-semibold uppercase tracking-widest ${BTC_ZONE_STYLE[v.zone.id]}`}>Zone {v.zone.label}</span>
                          : <span className="px-3 py-1 rounded-full border border-white/10 text-[11px] font-semibold uppercase tracking-widest text-zinc-400">Jauge indisponible</span>}
                        {v.market.mayer != null && <span className="text-[11px] font-semibold text-zinc-400">jauge {v.market.mayer.toLocaleString('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}</span>}
                      </div>

                      {/* Mois déjà travaillé : la satisfaction du « c'est fait », montant final du mois */}
                      {(() => {
                        const h0 = v.months?.[0];
                        if (!h0 || !h0.orders.length) return null;
                        const pr = h0.parts;
                        const hz = h0.zone || zid;
                        const [headline, text] = pr.renfort > 0
                          ? ['Tu as profité de la baisse', `Tu as renforcé de ${eurFmt(pr.renfort)} pendant que le Bitcoin était ${fall} % sous son record. C'est exactement le moment que ta stratégie attendait : ces achats-là font baisser ton prix moyen pour des années.`]
                          : h0.sell > 0
                            ? ['Tu as encaissé dans la hausse', `${eurFmt(h0.sell)} sécurisés pendant l'euphorie, ton coffre intact. Ces euros rechargent ta réserve pour la prochaine baisse.`]
                            : h0.status === 'pause'
                              ? ['Pause tenue', `Le marché était trop cher : tu n'as pas couru après le prix. ${eurFmt(h0.base)} sont partis en réserve, prêts pour les soldes.`]
                              : pr.dca === 0 && h0.status === 'en cours'
                                ? ['Achat libre noté', `${eurFmt(pr.libre)} en plus de ton plan, bien joué. Ton DCA du mois reste à valider ci-dessous.`]
                              : hz === 'soldes' || hz === 'profondes' || hz === 'fond'
                                ? ['Acheté en soldes', `Ton DCA renforcé est passé pendant que le Bitcoin était sous sa tendance. Les mois de soldes sont ceux qui font la performance.`]
                                : ['DCA consolidé', `Engagement tenu. Un mois de plus dans le plan : la régularité, c'est ce qui fait gagner le DCA sur 20 ans.`];
                        return (
                          <div className="rounded-tile p-5 space-y-3 border border-emerald-500/30 bg-emerald-500/10">
                            <div className="flex items-center justify-between gap-3">
                              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-emerald-300"><Check size={14} strokeWidth={3} /> Fait ce mois-ci</p>
                              {v.streak > 1 && <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-[11px] font-semibold text-emerald-200">{v.streak} mois d'affilée</span>}
                            </div>
                            <p className="text-2xl font-black italic leading-tight text-emerald-50">{headline}</p>
                            <p className="text-lg font-black text-white">{h0.buy > 0 ? `${eurFmt(h0.buy)} investis` : 'Aucun achat'}{h0.sell > 0 ? ` · ${eurFmt(h0.sell)} encaissés` : ''}</p>
                            <div className="flex flex-wrap gap-2">
                              {[['dca', 'DCA', 'text-orange-200 border-orange-500/30'], ['renfort', 'Renfort', 'text-amber-200 border-amber-500/30'], ['profit', 'Profit', 'text-emerald-200 border-emerald-500/30'], ['libre', 'Libre', 'text-zinc-200 border-white/15']]
                                .filter(([k]) => pr[k] > 0).map(([k, lbl, cls]) => (
                                  <span key={k} className={`px-3 py-1 rounded-full border text-[11px] font-semibold ${cls}`}>{lbl} {eurFmt(pr[k])}</span>
                                ))}
                            </div>
                            <p className="text-xs font-semibold text-zinc-300 leading-relaxed">{text}</p>
                          </div>
                        );
                      })()}

                      {/* LE conseil du moment (un seul chiffre d'achat, et une vente si elle est légitime) */}
                      {showBuy && (
                        <div className={`rounded-tile p-5 space-y-3 border ${r.amount > 0 ? 'bg-amber-500/10 border-amber-500/30' : 'bg-orange-500/10 border-orange-500/25'}`}>
                          <p className="text-[11px] font-semibold uppercase tracking-widest text-orange-300">{title}</p>
                          <p className="text-2xl font-black italic leading-tight text-orange-50">{a.buyTotal > 0 ? `${a.dcaValidated ? 'Encore possible : achète' : 'Achète'} ${eurFmt(a.buyTotal)} de Bitcoin` : 'Pause ce mois-ci'}</p>
                          {a.buyTotal > 0 && (
                            <div className="space-y-1 text-sm font-semibold text-zinc-200">
                              {a.dca > 0 && <p>• {eurFmt(a.dca)} — ton DCA du mois{zid === 'soldes' ? ' (×1,5, soldes)' : zid === 'profondes' || zid === 'fond' ? ' (×2)' : zid === 'cher' ? ' (réduit de moitié)' : ''}</p>}
                              {r.amount > 0 && <p>• {eurFmt(r.amount)} — {r.fromReserve ? `de ta réserve (palier${r.tiers.length > 1 ? 's' : ''} ${r.tiers.map(d => `−${Math.round(d * 100)} %`).join(' et ')})` : `en plus, de ta poche (${r.pocketMonths} mois de DCA)`}</p>}
                              {zr.amount > 0 && <p>• {eurFmt(zr.amount)} — {zr.pct >= 1 ? 'toute ta réserve (fond de cycle)' : `${Math.round(zr.pct * 100)} % de ta réserve`}{(v.plan.reserveEurc || 0) > 0 ? " · EURC d'abord" : ''}</p>}
                            </div>
                          )}
                          <p className="text-xs font-semibold text-zinc-300 leading-relaxed">{story}</p>
                          <button onClick={() => openBtcOrder(a.buyTotal > 0 ? 'advice' : 'pause')} className="w-full py-3.5 rounded-chip bg-orange-500 text-black text-[11px] font-black uppercase tracking-widest">{a.buyTotal > 0 ? "C'est fait : j'ai acheté" : 'Valider la pause'}</button>
                        </div>
                      )}

                      {a.sell.btc > 0 && (
                        <div className="rounded-tile p-5 space-y-3 border bg-emerald-500/10 border-emerald-500/30">
                          <p className="text-[11px] font-semibold uppercase tracking-widest text-emerald-300">Le marché paie</p>
                          <p className="text-2xl font-black italic leading-tight text-emerald-50">Vends {btcFmt(a.sell.btc)} BTC <span className="text-base">(≈ {eurFmt(a.sell.eur)})</span></p>
                          <p className="text-xs font-semibold text-zinc-300 leading-relaxed">Le BTC vaut ×{Math.max(...a.sell.mults)} ton prix moyen ({eurFmt(v.plan.pru)}) et la jauge est en zone {v.zone?.label || '—'}. Ta stratégie encaisse une partie de la part active — ton coffre ne bouge pas — et ces euros rechargent ta réserve pour le prochain creux.</p>
                          <button onClick={() => openBtcOrder('sell')} className="w-full py-3.5 rounded-chip bg-emerald-500 text-black text-[11px] font-black uppercase tracking-widest">C'est fait : j'ai vendu</button>
                        </div>
                      )}

                      {/* Invitation « si tu peux » : forte baisse qui dure, hors règles figées, une fois le conseil du mois fait */}
                      {v.dip && a.dcaValidated && a.buyTotal === 0 && (
                        v.dip.done ? (
                          <p className="text-sm font-semibold text-cyan-200">Bonus de soldes fait ce mois-ci : {eurFmt(v.dip.libre)} en plus. Bravo.</p>
                        ) : (
                          <div className="rounded-tile p-5 space-y-3 border border-cyan-500/30 bg-cyan-500/10">
                            <p className="text-[11px] font-semibold uppercase tracking-widest text-cyan-300">Si tu peux · la baisse dure</p>
                            <p className="text-2xl font-black italic leading-tight text-cyan-50">Ajoute {eurFmt(v.dip.amount - v.dip.libre)} en plus</p>
                            <p className="text-xs font-semibold text-zinc-300 leading-relaxed">Le Bitcoin est en zone {BTC_ZONE_LABEL[v.dip.zone]} depuis {v.dip.days} jours. Ton plan du mois est fait ; si ton budget le permet, {v.dip.zone === 'soldes' ? 'un DCA de base' : 'deux DCA de base'} de ta poche en plus profite de ces prix tant qu'ils durent. Facultatif, en dehors de tes règles.</p>
                            <button onClick={() => openBtcOrder('bonus')} className="w-full py-3.5 rounded-chip bg-cyan-500 text-black text-[11px] font-black uppercase tracking-widest">C'est fait : j'ai ajouté</button>
                          </div>
                        )
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => openBtcOrder('dca')} className="py-3 rounded-chip border border-white/10 text-[11px] font-semibold uppercase text-zinc-300 hover:bg-white/5">Valider un DCA</button>
                        <button onClick={() => openBtcOrder('libre')} className="py-3 rounded-chip border border-white/10 text-[11px] font-semibold uppercase text-zinc-300 hover:bg-white/5">+ Autre ordre</button>
                      </div>
                      <p className="text-[11px] font-semibold text-zinc-500 -mt-2">Conseils issus de ta stratégie, écrite à froid. La décision reste la tienne.</p>

                      <div className="flex justify-between items-center">
                        <p className="text-[11px] font-semibold text-zinc-400">Réserve {eurFmt(v.plan.reserve)}{v.kept.total > 0 ? ` · plan tenu ${v.kept.kept} / ${v.kept.total} mois` : ''}</p>
                        {v.stale && v.market.at && <p className="text-[11px] font-semibold text-zinc-500">Données du {new Date(v.market.at).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}</p>}
                      </div>
                      <button onClick={() => setCryptoView('btc')} className="w-full py-3 rounded-chip border border-orange-500/30 text-[11px] font-semibold uppercase text-orange-300 hover:bg-orange-500/10 flex items-center justify-center gap-1">Mon Bitcoin : bilan, graphe, journal <ChevronRight size={14} /></button>
                    </>
                  );
                })()}
              </div>
            )}

            {/* LISTE */}
            <Reorder.Group axis="y" values={cryptoAssets} onReorder={reorderCryptos} className="space-y-4"><AnimatePresence initial={false}>
              {cryptoAssets.length === 0 ? <p key="empty" className="text-center text-sm text-zinc-500 font-medium leading-relaxed py-6 px-6">Aucune crypto suivie. Le bouton + en ajoute une, avec la quantité détenue.</p> :
                cryptoAssets.map(a => (
                  <DraggableItem key={a.id} value={a}>
                    <div className="bg-zinc-900/30 border border-white/5 p-4 rounded-card flex justify-between items-center group relative overflow-hidden">
                      <div className="absolute left-2 top-5 bottom-5 w-1 rounded-full bg-orange-500" />
                      <div className="flex items-center gap-4">
                        <div className="w-11 h-11 bg-orange-500/10 rounded-chip flex items-center justify-center text-orange-400 text-[11px] font-semibold">{a.sym}</div>
                        <div>
                          <p className="text-sm font-black italic uppercase text-left text-zinc-200">{cryptoName(a.sym)}</p>
                          <p className="text-[11px] text-zinc-500 font-mono text-left">{Number(a.qty).toLocaleString('fr-FR', { maximumFractionDigits: 8 })} × {cryptoPrice(a) ? cryptoPrice(a).toLocaleString('fr-FR', { maximumFractionDigits: cryptoPrice(a) < 1 ? 6 : 2 }) + '€' : '—'}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-4">
                        <div className="flex flex-col items-end">
                          <span className="text-xl font-black italic text-orange-500">{cryptoValue(a).toLocaleString()}€</span>
                          <div className="flex gap-6 mt-0.5">
                            {a.sym === 'BTC' && a.plan
                              ? <button aria-label="Ouvrir Mon Bitcoin" onClick={() => setCryptoView('btc')} className="ib text-zinc-500 hover:text-orange-400"><ChevronRight size={15} /></button>
                              : <button aria-label="Modifier" onClick={() => openEditCrypto(a)} className="ib text-zinc-500 hover:text-orange-400"><Pencil size={13} /></button>}
                            <button onClick={() => commitWithUndo(`${a.sym} retiré`, { savingsAccounts: savingsAccounts.filter(x => x.id !== a.id) })} aria-label={`Retirer ${a.sym}`} className="ib text-zinc-500 hover:text-red-500"><Trash2 size={13} /></button>
                          </div>
                        </div>
                        <DragHandle />
                      </div>
                    </div>
                  </DraggableItem>
                ))}
            </AnimatePresence></Reorder.Group>
          </div>
        )}

        {/* --- PAGE IMMOBILIER (actif net = valeur du bien − capital restant dû) --- */}
        {activeTab === 'realestate' && (
          <div className="space-y-8 page-transition" style={pageStyle}>
            {!realEstate || !reStats ? (
              <div className="bg-gradient-to-br from-violet-900/40 to-purple-600/10 border border-violet-500/20 rounded-card p-9 relative overflow-hidden neon-pulse neon-pulse-amethyst text-center space-y-5">
                <div className="w-14 h-14 mx-auto bg-violet-500 rounded-tile flex items-center justify-center text-black shadow-lg shadow-violet-500/30"><Building2 size={28} strokeWidth={2.5} /></div>
                <p className="text-violet-300 text-[11px] font-semibold uppercase tracking-widest">Patrimoine immobilier</p>
                <p className="text-xs text-zinc-400 font-bold leading-relaxed">Renseigne la valeur du bien et les paramètres du crédit. L'actif net se recalcule ensuite tout seul à chaque prélèvement.</p>
                <button onClick={openRealEstate} className="w-full py-5 rounded-tile bg-violet-600 font-black text-lg uppercase shadow-xl">Configurer</button>
              </div>
            ) : (
              <>
                {/* HÉRO ACTIF NET — l'engrenage ouvre les réglages du bien (modal `realestate`) */}
                <div className="bg-gradient-to-br from-violet-900/40 to-purple-600/10 border border-violet-500/20 rounded-card p-9 relative overflow-hidden neon-pulse neon-pulse-amethyst">
                  <button onClick={openRealEstate} aria-label="Réglages du bien" className="absolute top-3 right-3 z-20 w-11 h-11 rounded-full flex items-center justify-center text-violet-300/60 hover:text-violet-200 hover:bg-violet-500/10 transition-all"><Settings size={16} strokeWidth={2.5} /></button>
                  <div className="flex justify-between items-center relative z-10">
                    <div>
                      <p className="text-violet-300 text-[11px] font-semibold uppercase tracking-widest mb-1">Actif net immobilier</p>
                      <h2 className="text-5xl font-black tracking-tighter italic text-violet-100">{reStats.netAsset.toLocaleString()}€</h2>
                      <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 mt-2">{Number(realEstate.value).toLocaleString()}€ − {Math.round(reStats.crd).toLocaleString()}€ restant dû − {Math.round(reStats.ira + reStats.releaseFees).toLocaleString()}€ frais de vente</p>
                      <p className="text-[11px] font-semibold uppercase tracking-widest text-violet-400/70 mt-1">À jour au {fmtDate(reStats.lastPaidDate)} · échéance {reStats.paid}/{reStats.schedule.length}</p>
                    </div>
                    <div className="w-14 h-14 shrink-0 bg-violet-500 rounded-tile flex items-center justify-center text-black shadow-lg shadow-violet-500/30"><Building2 size={28} strokeWidth={2.5} /></div>
                  </div>
                </div>

                {/* PROGRESSION DU REMBOURSEMENT */}
                <div className="bg-zinc-900/30 border border-white/5 rounded-card p-6 space-y-3">
                  <div className="flex justify-between items-end">
                    <div>
                      <p className="text-[11px] font-semibold uppercase text-zinc-500 tracking-widest">Capital remboursé</p>
                      <p className="text-2xl font-black italic text-violet-300">{Math.round(reStats.capitalPaid).toLocaleString()}€<span className="text-xs text-zinc-500 ml-2">/ {Number(realEstate.loan.principal).toLocaleString()}€</span></p>
                    </div>
                    <p className="text-xl font-black italic text-white">{reStats.progress.toFixed(1)}%</p>
                  </div>
                  <div className="h-2.5 rounded-full bg-black/50 overflow-hidden border border-white/5">
                    <div className="h-full rounded-full bg-gradient-to-r from-violet-400 to-fuchsia-500 shadow-[0_0_12px_rgba(139,92,246,0.6)]" style={{ width: `${Math.min(100, Math.max(0, reStats.progress))}%` }} />
                  </div>
                </div>

                {/* ENRICHISSEMENT : ce que la prochaine mensualité met dans votre poche vs ce qu'elle coûte */}
                {reStats.next && (() => {
                  const tot = reStats.next.capital + reStats.next.interest + reStats.next.insurance;
                  const pct = tot > 0 ? (reStats.next.capital / tot) * 100 : 0;
                  return (
                    <div className="bg-zinc-900/30 border border-violet-500/20 rounded-card p-6 space-y-4">
                      <div className="flex justify-between items-start gap-4">
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-widest text-violet-400">Vous vous enrichissez de</p>
                          <p className="text-3xl font-black italic text-violet-200 mt-1 leading-none">{Math.round(reStats.next.capital).toLocaleString()}€<span className="text-xs text-zinc-500 ml-1.5">/mois</span></p>
                          <p className="text-xs text-zinc-400 font-semibold mt-1.5 leading-snug">capital remboursé, qui devient à vous</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 leading-none mb-1">Coût réel</p>
                          <p className="text-2xl font-black italic text-rose-400 leading-none">{Math.round(reStats.next.interest + reStats.next.insurance).toLocaleString()}€<span className="text-xs text-zinc-500 ml-1">/mois</span></p>
                          <p className="text-xs text-zinc-400 font-semibold mt-1.5 leading-snug">intérêts + assurance</p>
                        </div>
                      </div>
                      <div>
                        <div className="h-2.5 rounded-full bg-rose-500/40 overflow-hidden border border-white/5">
                          <div className="h-full rounded-full bg-gradient-to-r from-violet-400 to-fuchsia-500" style={{ width: `${pct}%` }} />
                        </div>
                        <p className="text-xs text-zinc-400 font-semibold mt-2">{Math.round(pct)}% de la mensualité est de l'épargne</p>
                      </div>
                    </div>
                  );
                })()}

                {/* JALONS */}
                <div className="bg-zinc-900/30 border border-white/5 rounded-card p-6">
                  <p className="text-[11px] font-semibold uppercase text-zinc-500 tracking-widest mb-4">Jalons</p>
                  <div className="space-y-3">
                    {reStats.milestones.filter(m => m.date).map(m => (
                      <div key={m.key} className="flex items-center gap-3">
                        <div className={`w-3 h-3 rounded-full shrink-0 border-2 ${m.done ? 'bg-violet-400 border-violet-400 shadow-[0_0_8px_rgba(167,139,250,0.7)]' : 'border-zinc-600'}`} />
                        <p className={`flex-1 text-xs font-black uppercase ${m.done ? 'text-violet-300' : 'text-zinc-300'}`}>{m.label}</p>
                        <div className="text-right">
                          <p className="text-xs font-black italic text-white">{m.date.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })}</p>
                          <p className="text-xs text-zinc-400 font-semibold">{m.done ? 'atteint' : `dans ${fmtDuration(m.n - reStats.paid)}`}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* COÛT TOTAL DU CRÉDIT */}
                <div className="bg-zinc-900/30 border border-white/5 rounded-card p-6 space-y-3">
                  <div className="flex justify-between items-end">
                    <div>
                      <p className="text-[11px] font-semibold uppercase text-zinc-500 tracking-widest">Coût du crédit payé</p>
                      <p className="text-2xl font-black italic text-rose-400">{Math.round(reStats.costPaid).toLocaleString()}€<span className="text-xs text-zinc-500 ml-2">/ {Math.round(reStats.totalCost).toLocaleString()}€</span></p>
                      <p className="text-xs text-zinc-400 font-semibold mt-1">intérêts + assurance sur toute la durée</p>
                    </div>
                    <p className="text-xl font-black italic text-white">{reStats.totalCost > 0 ? ((reStats.costPaid / reStats.totalCost) * 100).toFixed(1) : '0.0'}%</p>
                  </div>
                  <div className="h-2.5 rounded-full bg-black/50 overflow-hidden border border-white/5">
                    <div className="h-full rounded-full bg-rose-500/80" style={{ width: `${reStats.totalCost > 0 ? Math.min(100, (reStats.costPaid / reStats.totalCost) * 100) : 0}%` }} />
                  </div>
                </div>

                {/* STATS */}
                <div className="grid grid-cols-2 gap-3">
                  {[
                    ['Valeur du bien', `${Math.round(Number(realEstate.value) || 0).toLocaleString()}€`, 'estimation actuelle, modifiable dans les réglages', true],
                    ['Restant dû', `${Math.round(reStats.crd).toLocaleString()}€`, `fin ${fmtDate(reStats.endDate)}`],
                    ['LTV', `${reStats.ltv.toFixed(1)}%`, 'dette / valeur du bien'],
                    ['Indemnité de RA', `${Math.round(reStats.ira).toLocaleString()}€`, reStats.ira > 0 ? 'semestre d\'intérêts, plafond 3 % du CRD' : 'gratuite (15 ans de remboursement)'],
                    ['Mainlevée hypothèque', `${Math.round(reStats.releaseFees).toLocaleString()}€`, 'estimation, éditable'],
                    ['Fonds propres investis', `${Math.round(reStats.equityInvested).toLocaleString()}€`, 'apport + capital remboursé'],
                    ["Part de l'apport", `${reStats.apportShare.toFixed(1)}%`, `${Math.round(Number(realEstate.apport) || 0).toLocaleString()}€ sur ${Math.round(Number(realEstate.loan.principal) + (Number(realEstate.apport) || 0)).toLocaleString()}€`],
                    ['Intérêts payés', `${Math.round(reStats.interestPaid).toLocaleString()}€`, `sur ${Math.round(reStats.totalCost - reStats.schedule.length * (Number(realEstate.loan.insurance) || 0)).toLocaleString()}€ au total`],
                    ['Assurance payée', `${Math.round(reStats.insurancePaid).toLocaleString()}€`, `${Number(realEstate.loan.insurance).toLocaleString('fr-FR')}€ /mois`],
                    ['Mensualité', `${(Number(realEstate.loan.payment) + Number(realEstate.loan.insurance || 0)).toLocaleString('fr-FR', { minimumFractionDigits: 2 })}€`, 'assurance comprise'],
                    ['Échéances restantes', `${reStats.remaining}`, `${Math.floor(reStats.remaining / 12)} ans ${reStats.remaining % 12} mois`],
                  ].map(([lbl, val, sub, wide]) => (
                    <div key={lbl} className={`bg-zinc-900/30 border border-white/5 rounded-tile p-5 ${wide ? 'col-span-2' : ''}`}>
                      <p className="text-[11px] font-semibold uppercase text-zinc-500 tracking-widest leading-tight">{lbl}</p>
                      <p className="text-lg font-black italic text-white mt-1 leading-none">{val}</p>
                      <p className="text-xs text-zinc-400 font-semibold mt-1.5 leading-snug">{sub}</p>
                    </div>
                  ))}
                </div>

                {/* PROCHAINE ÉCHÉANCE */}
                {reStats.next ? (
                  <div className="bg-zinc-900/30 border border-violet-500/20 rounded-card p-6 flex justify-between items-center">
                    <div>
                      <p className="text-[11px] font-semibold uppercase text-violet-400 tracking-widest">Prochain prélèvement</p>
                      <p className="text-sm font-black italic text-white mt-1">{fmtDate(reStats.next.date)}</p>
                      <p className="text-xs text-zinc-400 font-semibold mt-1">{reStats.next.capital.toLocaleString('fr-FR', { minimumFractionDigits: 2 })}€ capital · {reStats.next.interest.toLocaleString('fr-FR', { minimumFractionDigits: 2 })}€ intérêts · {reStats.next.insurance.toLocaleString('fr-FR', { minimumFractionDigits: 2 })}€ assurance</p>
                    </div>
                    <p className="text-2xl font-black italic text-violet-300">{(reStats.next.capital + reStats.next.interest + reStats.next.insurance).toLocaleString('fr-FR', { minimumFractionDigits: 2 })}€</p>
                  </div>
                ) : (
                  <div className="bg-zinc-900/30 border border-emerald-500/20 rounded-card p-6 text-center">
                    <p className="text-[11px] font-semibold uppercase text-emerald-400 tracking-widest">Crédit soldé</p>
                  </div>
                )}

                {/* GRAPHES : où part la mensualité / qui possède le bien */}
                <div className="bg-zinc-900/30 border border-white/5 rounded-card p-5">
                  <div className="flex gap-2 mb-3">
                    {[['years', 'Mensualités'], ['own', 'Propriété']].map(([k, lbl]) => (
                      <button key={k} onClick={() => setReView(k)} className={`px-4 py-2 rounded-full text-[11px] font-semibold uppercase tracking-widest border transition-all ${reView === k ? 'bg-violet-500/20 border-violet-500/50 text-violet-300' : 'border-white/5 text-zinc-500'}`}>{lbl}</button>
                    ))}
                  </div>
                  {reView === 'years' ? (
                    <>
                      <div className="flex justify-between items-center px-2 mb-3">
                        <p className="text-[11px] font-semibold uppercase text-zinc-500 tracking-widest">Où part ma mensualité</p>
                        <div className="flex gap-2.5 text-[11px] font-semibold uppercase">
                          <span className="text-violet-300">● Capital</span>
                          <span className="text-rose-400">● Intérêts</span>
                          <span className="text-zinc-500">● Assur.</span>
                        </div>
                      </div>
                      <div className="h-52">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={reStats.years} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#ffffff08" vertical={false} />
                            <XAxis dataKey="year" tick={{ fill: '#71717a', fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} interval={4} />
                            <YAxis tick={{ fill: '#71717a', fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} tickFormatter={(v) => `${Math.round(v / 1000)}k`} width={38} />
                            <Tooltip content={<RealEstateYearTooltip />} cursor={{ fill: '#ffffff08' }} />
                            <Bar dataKey="capital" stackId="y" isAnimationActive={false}>
                              {reStats.years.map(y => <Cell key={y.year} fill={y.year === new Date().getFullYear() ? '#c4b5fd' : '#8b5cf6'} />)}
                            </Bar>
                            <Bar dataKey="interest" stackId="y" isAnimationActive={false}>
                              {reStats.years.map(y => <Cell key={y.year} fill={y.year === new Date().getFullYear() ? '#fb7185' : '#be123c'} />)}
                            </Bar>
                            <Bar dataKey="insurance" stackId="y" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                              {reStats.years.map(y => <Cell key={y.year} fill={y.year === new Date().getFullYear() ? '#a1a1aa' : '#52525b'} />)}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                      <p className="text-xs text-zinc-400 font-semibold px-2 mt-2">Barre claire = année en cours. La première et la dernière année sont partielles.</p>
                    </>
                  ) : (
                    (() => {
                      // Lecture directe sans toucher : 100 % empilé, banque (rose, en haut) qui
                      // rétrécit, part à vous (violet, en bas) qui grandit ; chiffres du jour en tête.
                      const now = reStats.chart[Math.max(1, reStats.paid) - 1] || reStats.chart[0];
                      const half = reStats.milestones[0];
                      return (
                        <>
                          <p className="text-[11px] font-semibold uppercase text-zinc-500 tracking-widest px-2 mb-3">Qui possède l'appart</p>
                          <div className="grid grid-cols-2 gap-2 mb-3">
                            <div className="rounded-tile border border-violet-500/30 bg-violet-500/10 px-3 py-2.5">
                              <p className="text-[11px] font-semibold uppercase tracking-widest text-violet-300">À vous aujourd'hui</p>
                              <p className="text-xl font-black italic text-violet-200 leading-none mt-1">{Math.round(now.ownPct)}%</p>
                              <p className="text-[11px] font-semibold text-zinc-500 mt-1">{now.owned.toLocaleString()}€</p>
                            </div>
                            <div className="rounded-tile border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-right">
                              <p className="text-[11px] font-semibold uppercase tracking-widest text-rose-300">Banque aujourd'hui</p>
                              <p className="text-xl font-black italic text-rose-300 leading-none mt-1">{Math.round(now.bankPct)}%</p>
                              <p className="text-[11px] font-semibold text-zinc-500 mt-1">{now.crd.toLocaleString()}€</p>
                            </div>
                          </div>
                          <div className="h-52 relative">
                            <ResponsiveContainer width="100%" height="100%">
                              <AreaChart data={reStats.chart} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
                                <XAxis dataKey="n" tick={{ fill: '#71717a', fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} interval={35} tickFormatter={(n) => { const d = reStats.chart[n - 1]?.date; return d ? String(d.getFullYear()) : ''; }} />
                                <YAxis domain={[0, 100]} ticks={[0, 50, 100]} tick={{ fill: '#71717a', fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}%`} width={38} />
                                <Tooltip content={<RealEstateOwnTooltip />} cursor={{ stroke: '#ffffff40' }} />
                                <Area type="monotone" dataKey="ownPct" stackId="o" stroke="#a78bfa" strokeWidth={2} fill="#8b5cf6" fillOpacity={0.55} dot={false} isAnimationActive={false} />
                                <Area type="monotone" dataKey="bankPct" stackId="o" stroke="#fb7185" strokeWidth={0} fill="#f43f5e" fillOpacity={0.28} dot={false} isAnimationActive={false} />
                                <ReferenceLine y={50} stroke="#ffffff30" strokeDasharray="3 3" />
                                <ReferenceLine x={now.n} stroke="#ffffff" strokeOpacity={0.7} strokeDasharray="4 4" label={{ value: "aujourd'hui", position: 'insideTopRight', fill: '#e4e4e7', fontSize: 10, fontWeight: 800 }} />
                                {half.n && <ReferenceLine x={half.n} stroke="#e879f9" strokeDasharray="2 4" label={{ value: `50/50 · ${half.date.getFullYear()}`, position: 'insideBottomLeft', fill: '#f5d0fe', fontSize: 10, fontWeight: 800 }} />}
                              </AreaChart>
                            </ResponsiveContainer>
                            {/* Étiquettes posées dans les zones : la banque occupe le haut-gauche, vous le bas-droit */}
                            <p className="pointer-events-none absolute left-12 top-3 text-[11px] font-semibold uppercase tracking-widest text-rose-200/90">Banque</p>
                            <p className="pointer-events-none absolute right-3 bottom-8 text-[11px] font-semibold uppercase tracking-widest text-violet-100">À vous</p>
                          </div>
                          <p className="text-xs text-zinc-400 font-semibold px-2 mt-2">La zone rose (dette) rétrécit à chaque prélèvement, la zone violette (votre part) grandit jusqu'à 100 % en {reStats.endDate ? reStats.endDate.getFullYear() : '—'}.</p>
                        </>
                      );
                    })()
                  )}
                </div>

                {/* SIMULATION DE REVALORISATION (non enregistrée) — data-no-swipe : glisser le curseur ne change pas d'onglet */}
                <div data-no-swipe className="bg-zinc-900/30 border border-white/5 rounded-card p-6 space-y-4">
                  <div className="flex justify-between items-center">
                    <div>
                      <p className="text-[11px] font-semibold uppercase text-zinc-500 tracking-widest">Revalorisation du bien</p>
                      <p className="text-xs text-zinc-400 font-semibold mt-1">simulation, n'est pas enregistrée</p>
                    </div>
                    <p className={`text-2xl font-black italic ${reGrowth > 0 ? 'text-emerald-400' : reGrowth < 0 ? 'text-rose-400' : 'text-white'}`}>{reGrowth > 0 ? '+' : ''}{reGrowth.toLocaleString('fr-FR')}%<span className="text-xs text-zinc-500 ml-1">/an</span></p>
                  </div>
                  <input type="range" min={-2} max={3} step={0.5} value={reGrowth} onChange={e => setReGrowth(Number(e.target.value))} className="w-full h-8 accent-violet-500 cursor-pointer" />
                  {/* MINI-COURBE : actif net fin d'année, on la parcourt du doigt pour choisir l'année */}
                  {reStats.netYears.length > 0 && (() => {
                    const pts = reStats.netYears;
                    const sel = pts.find(p => p.year === reYear)
                      || (reYear < pts[0].year ? pts[0] : pts[pts.length - 1]);
                    const delta = sel.net - reStats.netAsset;
                    const pick = (st) => {
                      const i = Number(st?.activeTooltipIndex);
                      if (Number.isInteger(i) && pts[i]) setReYear(pts[i].year);
                    };
                    return (
                      <div className="bg-black/30 border border-white/5 rounded-tile p-4">
                        <div className="flex justify-between items-end gap-3">
                          <div>
                            <p className="text-[11px] font-semibold uppercase text-zinc-500 tracking-widest">Actif net fin {sel.year}</p>
                            <p className="text-3xl font-black italic text-violet-200 mt-1 leading-none">{sel.net.toLocaleString()}€</p>
                          </div>
                          <p className={`text-xs font-black italic shrink-0 ${delta >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{delta >= 0 ? '+' : ''}{delta.toLocaleString()}€<span className="block text-[11px] not- font-semibold text-zinc-500 text-right">vs aujourd'hui</span></p>
                        </div>
                        <div className="h-28 mt-3 touch-none select-none cursor-crosshair">
                          <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={pts} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}
                              onMouseDown={pick} onMouseMove={(st, e) => { if (e?.buttons === 1) pick(st); }} onClick={pick}
                              onTouchStart={pick} onTouchMove={pick}>
                              <defs>
                                <linearGradient id="reYears" x1="0" y1="0" x2="0" y2="1">
                                  <stop offset="0%" stopColor="#a78bfa" stopOpacity={0.45} />
                                  <stop offset="100%" stopColor="#a78bfa" stopOpacity={0.02} />
                                </linearGradient>
                              </defs>
                              <XAxis dataKey="year" type="category" tick={{ fill: '#71717a', fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
                              <YAxis hide domain={['dataMin', 'dataMax']} />
                              <Tooltip content={() => null} cursor={false} />
                              <ReferenceLine x={sel.year} stroke="#c4b5fd" strokeDasharray="3 3" />
                              <Area type="monotone" dataKey="net" stroke="#a78bfa" strokeWidth={2} fill="url(#reYears)" isAnimationActive={false}
                                dot={(p) => (p.payload.year === sel.year
                                  ? <circle key={p.payload.year} cx={p.cx} cy={p.cy} r={5} fill="#c4b5fd" stroke="#18181b" strokeWidth={2} />
                                  : <g key={p.payload.year} />)} />
                            </AreaChart>
                          </ResponsiveContainer>
                        </div>
                        <p className="text-xs text-zinc-400 font-semibold mt-2 text-center">Glisse le doigt sur la courbe pour choisir l'année</p>
                      </div>
                    );
                  })()}
                  <p className="text-xs text-zinc-400 font-semibold leading-relaxed">S'applique à partir d'aujourd'hui : l'actif net du jour ne bouge pas. Modifie la « Propriété », les jalons et la courbe.</p>
                </div>
              </>
            )}
          </div>
        )}

        {/* --- PAGE PERSO (AVEC TOTAL MENSUEL AJOUTÉ) --- */}
        {activeTab === 'personal' && (
          <div className="space-y-8 page-transition" style={pageStyle}>
            {/* TOTAL FIXE MENSUEL */}
            <div className="bg-zinc-900/80 border border-white/10 rounded-card p-6 flex justify-between items-center relative overflow-hidden neon-pulse neon-pulse-ruby">
              <div className="absolute top-0 right-0 w-24 h-24 bg-rose-500/20 blur-xl"></div>
              <div>
                <p className="text-[11px] font-semibold uppercase text-rose-400 tracking-widest">Total Mensuel Fixe</p>
                <p className="text-3xl font-black italic text-white"><Swap v={personalTotal}>{personalTotal.toLocaleString()}€</Swap></p>
              </div>
              <div className="text-right">
                <p className="text-[11px] font-semibold uppercase text-emerald-500 tracking-widest leading-none mb-1">Pointées</p>
                <p className="text-2xl font-black italic text-emerald-400">{personalExpenses.filter(i => i.isPaid).length}<span className="text-sm text-zinc-500">/{personalExpenses.length}</span></p>
              </div>
            </div>

            {/* Ajouter : sous le total, pleine largeur (même place que sur Charges communes) */}
            <button
              onClick={() => { setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' }); setModal({ open: true, type: 'create_personal_expense' }); }}
              className="w-full min-h-[52px] -mt-2 rounded-tile bg-rose-500/15 border border-rose-400/30 text-rose-300 font-bold text-sm flex items-center justify-center gap-2"
            >
              <Plus size={18} /> Ajouter une charge perso
            </button>

            <Reorder.Group axis="y" values={personalExpenses} onReorder={(newList) => setPersonalExpenses(newList)} className="space-y-3 pb-4"><AnimatePresence initial={false}>
              {personalExpenses.map(item => (
                <DraggableItem key={item.id} value={item}>
                  <div className={`p-4 rounded-card border flex justify-between items-center group relative overflow-hidden bg-zinc-900/30 border-white/5`}>
                    <div className="flex items-center gap-4">
                      <button
                        onClick={() => togglePersonalPaid(item.id)}
                        aria-pressed={!!item.isPaid}
                        aria-label={`${item.label} payé ce mois-ci`}
                        className="ib-solo -m-1 rounded-full"
                      >
                        <span className={`paid-check w-9 h-9 rounded-full flex items-center justify-center border ${item.isPaid ? 'is-paid' : ''}`}>
                          <Check size={18} strokeWidth={4} />
                        </span>
                      </button>
                      <div className="flex flex-col">
                        <p className={`text-sm font-black uppercase text-left text-zinc-200`}>{item.label}</p>
                        {item.label.toLowerCase().includes('essence') ? (
                          <div className="flex items-center gap-2 mt-1 bg-black/30 px-2 py-1 rounded-chip border border-white/5">
                            <MessageSquare size={10} className="text-zinc-500" />
                            <input
                              type="text"
                              placeholder="Km..."
                              className="bg-transparent w-20 text-[11px] font-semibold text-zinc-300 outline-none placeholder:text-zinc-500"
                              value={item.comment || ''}
                              onChange={(e) => updatePersonalComment(item.id, e.target.value)}
                            />
                          </div>
                        ) : (
                          <p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest text-left">Charge Perso</p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="flex flex-col items-end">
                        <span className={`text-xl font-black italic text-rose-400`}>{Number(item.amount).toLocaleString()}€</span>
                        <div className="flex gap-6">
                          <button aria-label="Modifier" onClick={() => { setForm({ label: item.label, amount: item.amount, cat: 'fixed', startDate: '' }); setModal({ open: true, type: 'create_personal_expense', data: item }); }} className="ib text-zinc-500 hover:text-white"><Pencil size={14} /></button>
                          <button onClick={() => commitWithUndo(`« ${item.label} » supprimé`, { personalExpenses: personalExpenses.filter(i => i.id !== item.id) })} aria-label={`Supprimer ${item.label}`} className="ib text-zinc-500 hover:text-red-500"><Trash2 size={14} /></button>
                        </div>
                      </div>
                      <DragHandle />
                    </div>
                  </div>
                </DraggableItem>
              ))}
            </AnimatePresence></Reorder.Group>{personalExpenses.length === 0 && <p className="text-center text-sm text-zinc-500 font-medium leading-relaxed py-6 px-6">Aucune charge perso. Ajoute-les avec le bouton + pour les cocher chaque mois.</p>}
          </div>
        )}

        {/* --- PAGE CHARGES FIXES --- */}
        {activeTab === 'expenses' && (
          <div className="space-y-10 pb-4 text-white page-transition" style={pageStyle}>
            {/* TOTAL GLOBAL ET VIREMENT (le nom de la page est déjà affiché en haut) */}
            <div className="bg-zinc-900/80 border border-white/10 rounded-card p-6 flex justify-between items-center relative overflow-hidden neon-pulse neon-pulse-pink">
              <div className="absolute top-0 right-0 w-24 h-24 bg-pink-400/10 blur-xl"></div>
              <div>
                <p className="text-[11px] font-semibold uppercase text-pink-300 tracking-widest">Total Mensuel</p>
                <p className="text-3xl font-black italic text-white"><Swap v={(totals.totalFixed + totals.provision)}>{(totals.totalFixed + totals.provision).toLocaleString()}€</Swap></p>
                <p className="text-[11px] font-semibold text-zinc-500 uppercase tracking-widest mt-1">{totals.totalFixed.toLocaleString()}€ fixe + {totals.provision.toLocaleString()}€ provision</p>
              </div>
              <div className="text-right">
                <p className="text-[11px] font-semibold uppercase text-pink-300 tracking-widest leading-none mb-1">Virement / P</p>
                <p className="text-2xl font-black italic text-pink-300">{totals.virement.toLocaleString()}€</p>
              </div>
            </div>

            {/* Ajouter : sous le total, pleine largeur, fixe ou provision au choix dans le tiroir */}
            <button
              onClick={() => { setForm({ label: '', amount: '', cat: 'fixed', targetAccount: '', startDate: '' }); setModal({ open: true, type: 'expense' }); }}
              className="w-full min-h-[52px] -mt-4 rounded-tile bg-pink-400/15 border border-pink-300/30 text-pink-200 font-bold text-sm flex items-center justify-center gap-2"
            >
              <Plus size={18} /> Ajouter une charge
            </button>
            {/* VIREMENTS DU COMPTE JOINT : prochain attendu de chacun, validation anticipée (« Reçu ») */}
            {bankView && (
            (() => {
              // Virements : prochain attendu de chacun (« Reçu » s'il arrive plus tôt) + ceux validés en avance (annulables).
              const today = todayISO();
              const received = bankAccount?.received || {};
              const fmt = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
              const monthName = (m) => new Date(`${m}-15T12:00:00`).toLocaleDateString('fr-FR', { month: 'long' });
              const early = Object.entries(received).map(([k, v]) => [k, receivedDate(v)]).filter(([k, d]) => {
                const t = bankTransfers.find(x => String(x.id) === k.split(':')[0]);
                return t && `${k.split(':')[1]}-${String(t.day || 1).padStart(2, '0')}` > today && d <= today; // encore à venir à sa date prévue
              });
              return (
                <div className="bg-zinc-900/40 border border-white/10 rounded-tile p-5 space-y-3">
                  <div className="flex items-baseline justify-between gap-3"><p className="text-[11px] font-semibold uppercase tracking-[0.3em] text-pink-300">Vos virements</p><button type="button" onClick={openBank} className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 hover:text-white">Réglages</button></div>
                  <p className="text-xs text-zinc-500 font-semibold leading-snug">Ajoutés tout seuls au solde du compte joint le jour venu. Arrivé plus tôt ? « Reçu ».</p>
                  {bankTransfers.map(t => {
                    const n = nextTransfer(t, received, today);
                    if (!n) return null;
                    return (
                      <div key={t.id} className="flex items-center justify-between gap-3">
                        <span className="text-xs font-semibold text-zinc-300 min-w-0 truncate">{t.name || 'Virement'} · <span className="text-zinc-500">attendu le {fmt(n.date)}</span></span>
                        <button type="button" onClick={() => setTransferReceived(n.key, today)} className="shrink-0 px-3 py-1.5 rounded-chip border border-emerald-500/30 text-emerald-300 text-[11px] font-bold uppercase tracking-widest hover:bg-emerald-500/10">Reçu</button>
                      </div>
                    );
                  })}
                  {early.map(([k, d]) => {
                    const t = bankTransfers.find(x => String(x.id) === k.split(':')[0]);
                    return (
                      <div key={k} className="flex items-center justify-between gap-3">
                        <span className="text-xs font-semibold text-emerald-300/80 min-w-0 truncate">✓ {t.name || 'Virement'} de {monthName(k.split(':')[1])} reçu le {fmt(d)}</span>
                        <button type="button" onClick={() => setTransferReceived(k, null)} className="shrink-0 text-[11px] font-semibold uppercase tracking-widest text-zinc-500 hover:text-white">Annuler</button>
                      </div>
                    );
                  })}
                </div>
              );
            })()
            )}
            <section className="space-y-8">
              <div className="space-y-4">
                <div className="flex justify-between px-4 items-end">
                  <p className="text-[11px] font-semibold text-pink-300 uppercase tracking-[0.4em] leading-none">Mensuel Fixe</p>
                  <p className="text-xl font-black italic text-pink-300 leading-none">{totals.totalFixed.toLocaleString()}€</p>
                </div>
                <Reorder.Group axis="y" values={fixedExpenses} onReorder={(newList) => setFixedExpenses(newList)} className="bg-zinc-900/20 border border-pink-400/10 rounded-card p-2 space-y-2"><AnimatePresence initial={false}>
                  {fixedExpenses.map(e => (
                    <DraggableItem key={e.id} value={e}>
                      <div className="bg-zinc-900/30 border border-white/5 p-4 rounded-card flex justify-between items-center group relative overflow-hidden">
                        <div className="absolute left-2 top-5 bottom-5 w-1 rounded-full bg-pink-300/70" />
                        <div className="flex items-center gap-4">
                          <div className="w-10 h-10 bg-pink-400/10 rounded-chip flex items-center justify-center text-pink-300">{getIcon(e.name)}</div>
                          <div>
                            <p className="text-sm font-black italic uppercase text-left">{e.name}</p>
                            <p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest text-left">{e.day ? `Prélevée le ${e.day}` : 'Charge fixe · le 1er'}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-4">
                          <div className="flex flex-col items-end">
                            <span className="text-xl font-black italic text-pink-300">{Number(e.amount).toLocaleString()}€</span>
                            <div className="flex gap-6">
                              <button aria-label="Modifier" onClick={() => { setForm({ label: e.name, amount: e.amount, cat: 'fixed', startDate: '', day: e.day || '' }); setModal({ open: true, type: 'expense', data: e }); }} className="ib text-zinc-500 hover:text-white"><Pencil size={14} /></button>
                              <button onClick={() => commitWithUndo(`Charge « ${e.name} » supprimée`, { fixedExpenses: fixedExpenses.filter(x => x.id !== e.id) })} aria-label={`Supprimer ${e.name}`} className="ib text-zinc-500 hover:text-red-500"><Trash2 size={14} /></button>
                            </div>
                          </div>
                          <DragHandle />
                        </div>
                      </div>
                    </DraggableItem>
                  ))}
                </AnimatePresence></Reorder.Group>{fixedExpenses.length === 0 && <p className="text-center text-sm text-zinc-500 font-medium leading-relaxed py-6 px-6">Aucune charge mensuelle. Loyer, énergie, abonnements : tout ce que vous payez à deux.</p>}
              </div>
              <div className="space-y-4">
                <div className="flex justify-between px-4 items-end">
                  <p className="text-[11px] font-semibold text-amber-400 uppercase tracking-[0.4em] leading-none">Provisions Annuelles</p>
                  <div className="text-right">
                    <p className="text-xl font-black italic text-amber-400 leading-none">{totals.totalAnnual.toLocaleString()}€<span className="text-[11px] text-amber-600 not- font-semibold"> /an</span></p>
                    <p className="text-[11px] font-semibold text-zinc-500 uppercase tracking-widest mt-1">≈ {totals.provision.toLocaleString()}€ /mois</p>
                  </div>
                </div>
                {/* Les dépenses programmées (`noProvision`) partagent ce tableau mais
                    s'affichent sur le dashboard : on les garde hors de cette liste. */}
                <Reorder.Group axis="y" values={provisionItems} onReorder={(newList) => setAnnualExpenses([...newList, ...annualExpenses.filter(e => e.noProvision)])} className="bg-zinc-900/20 border border-amber-500/20 rounded-card p-2 space-y-2"><AnimatePresence initial={false}>
                  {provisionItems.map(e => (
                    <DraggableItem key={e.id} value={e}>
                      <div className="bg-zinc-900/30 border border-white/5 p-4 rounded-card flex justify-between items-center group relative overflow-hidden">
                        <div className="absolute left-2 top-5 bottom-5 w-1 rounded-full bg-amber-400" />
                        <div className="flex items-center gap-4">
                          <div className="w-10 h-10 bg-amber-500/10 rounded-chip flex items-center justify-center text-amber-400"><Calendar size={18} /></div>
                          <div>
                            <p className="text-sm font-black italic uppercase text-left">{e.name}</p>
                            {dueList(e).length > 0
                              ? <p className="text-[11px] text-amber-400 font-semibold uppercase tracking-widest text-left">
                                  {dueList(e).length > 1
                                    ? `${dueList(e).length} prélèvements · ${Math.round(dueTotal(e)).toLocaleString()}€ · dès ${new Date(dueList(e)[0].date).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })}`
                                    : `Prélèvement ${new Date(dueList(e)[0].date).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })} · ${Math.round(dueTotal(e)).toLocaleString()}€`}
                                </p>
                              : <p className="text-[11px] text-zinc-500 font-semibold uppercase tracking-widest text-left">{e.startDate ? `Dès ${new Date(e.startDate).toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' })}` : 'Provision'}</p>}
                          </div>
                        </div>
                        <div className="flex items-center gap-4">
                          <div className="flex flex-col items-end">
                            <span className="text-xl font-black italic text-amber-400">{Number(e.amount).toLocaleString()}€<span className="text-[11px] text-zinc-500 not- font-semibold"> · {Math.round((Number(e.amount) || 0) / 12).toLocaleString()}€/m</span></span>
                            <div className="flex gap-6">
                              <button onClick={() => { const l = dueList(e); setDueDraft(l.length ? l.map((d, i) => ({ id: d.id ?? Date.now() + i, date: d.date, amount: String(d.amount ?? '') })) : [{ id: Date.now(), date: '', amount: String(e.amount ?? '') }]); setModal({ open: true, type: 'due_date', data: e }); }} aria-label={`Échéances de ${e.name}`} className={`ib ${dueList(e).length ? 'text-amber-400' : 'text-zinc-500 hover:text-amber-400'}`}><CalendarClock size={14} /></button>
                              <button aria-label="Modifier" onClick={() => { setForm({ label: e.name, amount: e.amount, cat: 'annual', startDate: e.startDate || '' }); setModal({ open: true, type: 'expense', data: e }); }} className="ib text-zinc-500 hover:text-white"><Pencil size={14} /></button>
                              <button onClick={() => commitWithUndo(`Provision « ${e.name} » supprimée`, { annualExpenses: annualExpenses.filter(x => x.id !== e.id) })} aria-label={`Supprimer ${e.name}`} className="ib text-zinc-500 hover:text-red-500"><Trash2 size={14} /></button>
                            </div>
                          </div>
                          <DragHandle />
                        </div>
                      </div>
                    </DraggableItem>
                  ))}
                </AnimatePresence></Reorder.Group>{provisionItems.length === 0 && <p className="text-center text-sm text-zinc-500 font-medium leading-relaxed py-6 px-6">Aucune provision. Une charge annuelle (taxe foncière, assurance…) se met de côté chaque mois.</p>}
              </div>
            </section>
          </div>
        )}

        {/* --- HISTORIQUE --- */}
        {activeTab === 'history' && (
          <div className="space-y-8 pb-4 page-transition" style={pageStyle}>
            <button onClick={() => goTab(tabs.includes(journalFrom) ? journalFrom : 'dashboard')} className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-slate-300 hover:text-white"><ArrowLeft size={16} /> {(TABS.find(t => t.id === journalFrom) || TABS[0]).label}</button>
            <div className="bg-gradient-to-br from-zinc-900 to-slate-700/60 rounded-card p-10 border border-white/5 shadow-2xl relative neon-pulse neon-pulse-platinum">
              <p className="text-slate-300 text-[11px] font-semibold uppercase mb-1">Journal des Flux</p>
              <h2 className="text-7xl font-black italic tracking-tighter leading-none">{history.filter(h => showArchives ? h.isArchived : !h.isArchived).length}</h2>
              <button onClick={() => setShowArchives(!showArchives)} className="absolute top-8 right-8 bg-black/20 p-3 rounded-chip text-slate-200 hover:bg-black/40 transition-all flex items-center gap-2">
                <Archive size={18} />
                <span className="text-[11px] font-semibold uppercase">{showArchives ? "Actifs" : "Archives"}</span>
              </button>
            </div>
            <Reorder.Group axis="y" values={history} onReorder={(newList) => setHistory(newList)} className="space-y-4"><AnimatePresence initial={false}>
              {history.filter(h => showArchives ? h.isArchived : !h.isArchived).map(h => (
                <DraggableItem key={h.id} value={h}>
                  <div className={`bg-zinc-900/30 border border-white/5 p-6 rounded-card flex flex-wrap gap-y-3 justify-between items-center relative group ${h.isArchived ? 'opacity-50' : ''}`}>
                    <div className="flex items-center gap-4 flex-1 min-w-0">
                      <div className={`min-w-12 w-12 h-12 rounded-chip flex items-center justify-center shrink-0 ${h.type === 'payment' ? 'bg-red-500/10 text-red-500' : h.type === 'reimb' ? 'bg-emerald-500/10 text-emerald-500' : h.type === 'advance' ? 'bg-amber-500/10 text-amber-500' : 'bg-teal-500/10 text-teal-400'}`}>
                        {h.type === 'payment' ? <ArrowUpRight size={20} /> : h.type === 'reimb' ? <ArrowDownLeft size={20} /> : h.type === 'advance' ? <Coins size={20} /> : <HistoryIcon size={20} />}
                      </div>
                      <div className="flex flex-col gap-2 min-w-0 pr-2">
                        <div>
                          <p className="text-sm font-black italic uppercase truncate">{h.label}</p>
                          <p className="text-[11px] text-zinc-500 font-semibold uppercase">{h.date}</p>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 relative z-10">
                      <span className={`font-black italic text-xl ${h.type === 'payment' ? 'text-red-500' : h.type === 'reimb' ? 'text-emerald-500' : h.type === 'advance' ? 'text-amber-500' : 'text-teal-400'}`}>
                        {h.type === 'payment' || h.type === 'advance' ? '-' : '+'}{Number(h.amount).toLocaleString()}€
                      </span>
                      <DragHandle />
                    </div>
                    {/* Actions sur leur propre ligne : trois cibles de 44 px ne tiennent pas sous le libellé */}
                    <div className="w-full pl-16">
                      <div className="flex gap-6 items-center bg-black/20 p-3 w-max rounded-chip border border-white/5">
                        <button aria-label={`${h.isArchived ? 'Désarchiver' : 'Archiver'} ${h.label}`} onClick={() => handleArchiveHistory(h)} className="ib text-zinc-500 hover:text-amber-500"><Archive size={16} /></button>
                        {!h.isArchived && <button aria-label={`Modifier ${h.label}`} onClick={() => handleEditHistory(h)} className="ib text-zinc-500 hover:text-slate-200"><Pencil size={16} /></button>}
                        <button aria-label={`Supprimer ${h.label}`} onClick={() => handleDeleteHistory(h)} className="ib text-zinc-500 hover:text-red-500"><Trash2 size={16} /></button>
                      </div>
                    </div>
                  </div>
                </DraggableItem>
              ))}
            </AnimatePresence></Reorder.Group>{history.filter(h => showArchives ? h.isArchived : !h.isArchived).length === 0 && <p className="text-center text-sm text-zinc-500 font-medium leading-relaxed py-6 px-6">{showArchives ? 'Aucune écriture archivée.' : 'Aucun flux pour l\'instant. Dépenses, recettes et avances s\'inscrivent ici.'}</p>}

          </div>
        )}
        {/* --- TIROIR DE SAISIE : monte du bas (320 ms), redescend (200 ms). AnimatePresence garde
            le dernier contenu affiché pendant la sortie, donc rien ne « saute » en se fermant. --- */}
        <MotionConfig reducedMotion="user">
        <AnimatePresence>
        {modal.open && (
          <div key="sheet" ref={sheetWrap} data-no-swipe className="fixed inset-0 m-0 z-[200] flex items-end justify-center" style={{ paddingBottom: 'var(--kb, 0px)' }}>
            <MotionDiv
              aria-hidden="true"
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
              onClick={requestClose}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: { duration: 0.24, ease: 'easeOut' } }}
              exit={{ opacity: 0, transition: { duration: 0.2, ease: 'easeOut' } }}
            />
            <MotionDiv
              role="dialog"
              aria-modal="true"
              aria-labelledby="sheet-title"
              className="relative bg-zinc-900 border border-white/10 border-b-0 w-full max-w-md rounded-t-card px-6 pb-[max(2rem,env(safe-area-inset-bottom))] shadow-2xl overflow-y-auto overscroll-contain"
              style={{ maxHeight: 'calc(100dvh - var(--kb, 0px) - 1.5rem)' }}
              initial={{ y: '100%' }}
              animate={{ y: 0, transition: { duration: 0.32, ease: [0.32, 0.72, 0, 1] } }}
              exit={{ y: '100%', transition: { duration: 0.2, ease: [0.32, 0.72, 0, 1] } }}
              drag="y"
              dragControls={sheetDrag}
              dragListener={false}
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0.04, bottom: 0.7 }}
              dragSnapToOrigin
              onDragEnd={(e, info) => { if (info.offset.y > 110 || info.velocity.y > 500) requestClose(); }}
            >
              {/* Poignée : on la tire vers le bas pour fermer (un geste vif suffit). */}
              <div
                onPointerDown={(e) => sheetDrag.start(e)}
                className="sticky top-0 z-10 -mx-6 pt-3 pb-4 flex justify-center bg-zinc-900 cursor-grab touch-none"
              >
                <span aria-hidden="true" className="w-10 h-1.5 rounded-full bg-zinc-700" />
              </div>
              <div className="flex justify-between items-center mb-8">
                <h2 id="sheet-title" className="text-2xl font-black italic uppercase text-white">
                  {modal.type === 'create_savings_account' ? 'Nouveau Compte' : modal.type === 'savings_transaction' ? 'Mouvement' : modal.type === 'savings_advance' ? 'Avance Épargne' : modal.type === 'create_personal_expense' ? 'Dépense Perso' : modal.type === 'portfolio' ? 'Portefeuille' : modal.type === 'rename_savings' ? 'Renommer' : modal.type === 'due_date' ? 'Échéances' : (modal.type === 'exceptional' && dueDraft.length > 0) ? 'Dépense programmée' : (modal.type === 'add_crypto' || modal.type === 'edit_crypto') ? 'Crypto' : modal.type === 'realestate' ? 'Mon bien' : (modal.type === 'pending' && form.targetPending) ? 'Ajout à une avance' : (MODAL_TITLES[modal.type] || 'Opération')}
                </h2>
                <button type="button" onClick={requestClose} aria-label="Fermer" className="ib-solo -mr-3 text-zinc-500"><X size={28} /></button>
              </div>

              {modal.type === 'profile' ? (() => {
                // Réglages en sous-pages : liste groupée, puis une page par réglage (retour ‹ Réglages).
                // Retour par « Mot de passe oublié » : directement la page du mot de passe, sans retour.
                const view = modal.data?.recovery ? 'pw' : profileView;
                const go = (v) => { setProfileMsg(null); setShowPw(false); setProfileView(v); };
                const row = (key, Icon, tint, title, sub, onClick, last) => (
                  <button key={key} type="button" onClick={onClick} className={`press w-full flex items-center gap-3 px-4 py-3.5 text-left ${last ? '' : 'border-b border-white/5'}`}>
                    <span className={`w-9 h-9 shrink-0 rounded-chip flex items-center justify-center ${tint}`}><Icon size={17} /></span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-bold text-white">{title}</span>
                      {sub && <span className="block text-[11px] font-semibold text-zinc-500 truncate">{sub}</span>}
                    </span>
                    <ChevronRight size={16} className="text-zinc-600 shrink-0" />
                  </button>
                );
                const group = (label, children) => (
                  <section className="space-y-2">
                    <h3 className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 pl-4">{label}</h3>
                    <div className="bg-black/40 border border-white/10 rounded-tile overflow-hidden">{children}</div>
                  </section>
                );
                if (view === 'pw' || view === 'email') return (
                  <div className="space-y-6">
                    {!modal.data?.recovery && (
                      <button type="button" onClick={() => go('')} className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-emerald-400 hover:text-emerald-300"><ArrowLeft size={16} /> Réglages</button>
                    )}
                    <h3 className="flex items-center gap-2 text-lg font-black text-white">
                      {view === 'pw' ? <><KeyRound size={18} className="text-emerald-400" /> {modal.data?.recovery ? 'Choisis ton nouveau mot de passe' : 'Mot de passe'}</> : <><Mail size={18} className="text-emerald-400" /> Adresse e-mail</>}
                    </h3>
                    {view === 'email' && <p className="text-xs text-zinc-500 font-semibold">Actuelle : <span className="text-zinc-300">{session?.user?.email}</span></p>}
                    {view === 'pw' ? (
                  <form onSubmit={handlePasswordChange} className="space-y-3">
                    <div className="relative">
                      <input type={showPw ? 'text' : 'password'} autoComplete="new-password" placeholder="Nouveau mot de passe" aria-label="Nouveau mot de passe" className="w-full bg-black/50 border border-white/10 rounded-chip p-4 outline-none focus:border-emerald-500 font-semibold text-white pr-14" value={form.pw1 || ''} onChange={e => setForm({ ...form, pw1: e.target.value })} />
                      <button type="button" onClick={() => setShowPw(!showPw)} aria-label={showPw ? 'Masquer le mot de passe' : 'Afficher le mot de passe'} className="ib-solo absolute right-1 top-1/2 -translate-y-1/2 text-zinc-400">{showPw ? <EyeOff size={18} /> : <Eye size={18} />}</button>
                    </div>
                    <input type={showPw ? 'text' : 'password'} autoComplete="new-password" placeholder="Confirmer" aria-label="Confirmer le nouveau mot de passe" className="w-full bg-black/50 border border-white/10 rounded-chip p-4 outline-none focus:border-emerald-500 font-semibold text-white" value={form.pw2 || ''} onChange={e => setForm({ ...form, pw2: e.target.value })} />
                    <p className="text-xs text-zinc-500 font-medium">8 caractères minimum. Tes données ne changent pas.</p>
                    {profileMsg?.where === 'pw' && <p role={profileMsg.ok ? 'status' : 'alert'} className={`text-sm font-semibold leading-snug ${profileMsg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{profileMsg.text}</p>}
                    <button type="submit" disabled={profileBusy === 'pw'} className="w-full min-h-[52px] rounded-tile bg-emerald-600 text-white font-black uppercase tracking-tight disabled:opacity-60">{profileBusy === 'pw' ? 'Enregistrement…' : 'Changer le mot de passe'}</button>
                  </form>
                    ) : (
                  <form onSubmit={handleEmailChange} className="space-y-3">
                    <input type="email" autoComplete="email" placeholder="Nouvelle adresse" aria-label="Nouvelle adresse e-mail" className="w-full bg-black/50 border border-white/10 rounded-chip p-4 outline-none focus:border-emerald-500 font-semibold text-white" value={form.newEmail || ''} onChange={e => setForm({ ...form, newEmail: e.target.value })} />
                    <p className="text-xs text-zinc-500 font-medium">Un lien de confirmation part sur la nouvelle adresse.</p>
                    {profileMsg?.where === 'email' && <p role={profileMsg.ok ? 'status' : 'alert'} className={`text-sm font-semibold leading-snug ${profileMsg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{profileMsg.text}</p>}
                    <button type="submit" disabled={profileBusy === 'email'} className="w-full min-h-[52px] rounded-tile border border-white/15 text-white font-black uppercase tracking-tight disabled:opacity-60">{profileBusy === 'email' ? 'Envoi…' : "Changer l'adresse"}</button>
                  </form>
                    )}
                  </div>
                );
                return (
                <div className="space-y-7">
                  {/* Compte */}
                  <div className="flex items-center gap-4 px-1">
                    <div aria-hidden="true" className="w-12 h-12 shrink-0 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center text-lg font-black uppercase">{(session?.user?.email || '?')[0]}</div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Connecté avec</p>
                      <p className="text-white font-bold truncate">{session?.user?.email}</p>
                    </div>
                  </div>

                  {group('Mes données', <>
                    {row('journal', HistoryIcon, 'bg-slate-500/15 text-slate-300', 'Journal des flux', `${history.filter(h => !h.isArchived).length} opérations actives · archives`, () => { setModal({ open: false, type: '', data: null }); goTab('history'); })}
                    {row('bank', Wallet, 'bg-emerald-500/15 text-emerald-300', 'Compte joint', bankView ? `Solde du jour ${Math.round(bankView.balance).toLocaleString()}€ · repartir du solde de la banque` : 'Suivre le solde en direct', openBank, true)}
                  </>)}

                  {group('Sécurité', <>
                    {row('pw', KeyRound, 'bg-emerald-500/15 text-emerald-300', 'Mot de passe', 'Changer le mot de passe', () => go('pw'))}
                    {row('email', Mail, 'bg-emerald-500/15 text-emerald-300', 'Adresse e-mail', session?.user?.email, () => go('email'), true)}
                  </>)}

                  <section className="space-y-2">
                    <h3 className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 pl-4">Apparence</h3>
                    <div role="radiogroup" aria-label="Apparence" className="grid grid-cols-3 gap-1 p-1 rounded-tile bg-black/40 border border-white/10">
                      {[['dark', 'Sombre'], ['light', 'Clair'], ['auto', 'Auto']].map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          role="radio"
                          aria-checked={theme === id}
                          onClick={() => setTheme(id)}
                          className={`min-h-[44px] rounded-chip text-sm font-semibold ${theme === id ? 'bg-zinc-800 text-white' : 'text-zinc-500'}`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-zinc-500 font-medium pl-4">Auto suit le téléphone. Gardé sur cet appareil.</p>
                  </section>

                  {/* Déconnexion */}
                  <button type="button" onClick={handleLogout} className="w-full min-h-[52px] rounded-tile border border-red-500/30 text-red-400 font-bold text-sm flex items-center justify-center gap-2">
                    <LogOut size={18} /> Se déconnecter
                  </button>
                </div>
                );
              })()
              : (
              <form onSubmit={handleForm} className="space-y-8">
                {(modal.type === 'due_date' || (modal.type === 'exceptional' && dueDraft.length > 0)) && (
                  <div className="space-y-4">
                    {modal.type === 'due_date' && <div className="bg-black/40 border border-amber-500/20 rounded-chip p-5">
                      <p className="text-[11px] font-semibold uppercase tracking-widest text-amber-600 leading-none mb-2">Provision annuelle</p>
                      <p className="text-lg font-black italic uppercase text-amber-400 leading-none">{modal.data?.name}</p>
                      <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 mt-2">Prévisionnel {Number(modal.data?.amount || 0).toLocaleString()}€ /an</p>
                    </div>}

                    <p className="text-[11px] font-semibold uppercase text-amber-500 pl-2">Prélèvements prévus</p>
                    {dueDraft.map((d, i) => (
                      <div key={d.id} className="bg-black/40 border border-white/10 rounded-chip p-3 space-y-2">
                        <div className="flex items-center gap-2">
                          <span className="shrink-0 w-5 text-center text-[11px] font-semibold text-amber-600">{i + 1}</span>
                          <input
                            type="date"
                            className="flex-1 min-w-0 bg-black/50 border border-white/10 rounded-chip px-3 py-2.5 outline-none focus:border-amber-500 font-bold text-white text-sm [color-scheme:dark]"
                            value={d.date}
                            onChange={ev => setDueDraft(dueDraft.map(x => x.id === d.id ? { ...x, date: ev.target.value } : x))} />
                          <button type="button" onClick={() => setDueDraft(dueDraft.filter(x => x.id !== d.id))} className="ib-solo -mr-2 shrink-0 text-zinc-500 hover:text-red-500" aria-label="Supprimer cette échéance"><X size={16} /></button>
                        </div>
                        <div className="flex items-center gap-2 pl-7">
                          <span className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Montant</span>
                          <input
                            type="number" step="0.01" inputMode="decimal" placeholder="0"
                            className="flex-1 min-w-0 bg-black/50 border border-white/10 rounded-chip px-3 py-2.5 outline-none focus:border-amber-500 font-black text-amber-400 text-sm text-right"
                            value={d.amount}
                            onChange={ev => setDueDraft(dueDraft.map(x => x.id === d.id ? { ...x, amount: ev.target.value } : x))} />
                          <span className="text-sm font-black text-zinc-500 pr-1">EUR</span>
                        </div>
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={() => setDueDraft([...dueDraft, { id: Date.now(), date: '', amount: '' }])}
                      className="w-full py-3 rounded-chip border border-dashed border-amber-500/40 text-amber-500 font-black text-[11px] uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-amber-500/10 transition-colors">
                      <Plus size={16} /> Ajouter une échéance
                    </button>

                    {dueDraft.length > 0 && (() => {
                      const tot = dueDraft.reduce((a, d) => a + (parseFloat(String(d.amount).replace(',', '.')) || 0), 0);
                      const ecart = modal.type === 'due_date' ? Math.round(tot - (Number(modal.data?.amount) || 0)) : 0;
                      return (
                        <div className="flex justify-between items-baseline px-2 pt-1">
                          <span className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Total {dueDraft.length} échéance{dueDraft.length > 1 ? 's' : ''}</span>
                          <span className="text-right">
                            <span className="text-lg font-black italic text-amber-400">{Math.round(tot).toLocaleString()}€</span>
                            {ecart !== 0 && <span className="block text-[11px] font-semibold text-zinc-500">{ecart > 0 ? '+' : ''}{ecart.toLocaleString()}€ vs prévisionnel</span>}
                          </span>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Nouvelle avance ou cumul sur une avance déjà ouverte (dashboard + épargne). */}
                {(modal.type === 'pending' || modal.type === 'savings_advance') && (() => {
                  const list = modal.type === 'pending' ? pending : savingsPending;
                  if (list.length === 0) return null;
                  const sel = list.find(p => p.id === form.targetPending);
                  const add = toNum(form.amount) || 0;
                  return (
                    <div className="space-y-3">
                      <p className="text-[11px] font-semibold uppercase text-amber-500 pl-2">Avance</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" onClick={() => setForm({ ...form, targetPending: '' })} className={`px-4 py-2 rounded-chip text-xs font-bold uppercase border ${!form.targetPending ? 'bg-amber-500 border-amber-500 text-black' : 'border-zinc-800 text-zinc-500'}`}>+ Nouvelle</button>
                        {list.map(p => (
                          <button type="button" key={p.id} onClick={() => setForm({ ...form, targetPending: p.id })} className={`px-4 py-2 rounded-chip text-xs font-bold uppercase border ${form.targetPending === p.id ? 'bg-amber-500 border-amber-500 text-black' : 'border-zinc-800 text-zinc-500'}`}>{p.label} · {Number(p.amount).toLocaleString()}€</button>
                        ))}
                      </div>
                      {sel && (
                        <div className="bg-black/40 border border-amber-500/20 rounded-chip p-5">
                          <p className="text-[11px] font-semibold uppercase tracking-widest text-amber-600 leading-none mb-2">Cumul sur avance existante</p>
                          <p className="text-lg font-black italic uppercase text-amber-400 leading-none">{sel.label}</p>
                          <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 mt-2">{Number(sel.amount).toLocaleString()}€ <span className="text-zinc-500">→</span> <span className="text-amber-400">{Math.round(sel.amount + add).toLocaleString()}€</span></p>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {modal.type !== 'due_date' && modal.type !== 'repay_partial' && modal.type !== 'repay_savings_advance' && modal.type !== 'savings_transaction' && modal.type !== 'portfolio' && modal.type !== 'add_crypto' && modal.type !== 'edit_crypto' && modal.type !== 'btc_plan' && modal.type !== 'btc_order' && modal.type !== 'dca_plan' && modal.type !== 'dca_order' && modal.type !== 'bank' && modal.type !== 'av_setup' && modal.type !== 'av_op' && !form.targetPending && (
                  <div className="space-y-6">
                    {modal.type === 'expense' && (
                      <div className="flex gap-2 bg-black/50 p-1 rounded-chip">
                        <button type="button" onClick={() => setForm({ ...form, cat: 'fixed' })} className={`flex-1 py-3 rounded-chip text-xs font-black uppercase transition-all ${form.cat === 'fixed' ? 'bg-pink-400/30 border border-pink-300/30 text-pink-100' : 'text-zinc-500'}`}>Mensuel</button>
                        <button type="button" onClick={() => setForm({ ...form, cat: 'annual' })} className={`flex-1 py-3 rounded-chip text-xs font-black uppercase transition-all ${form.cat === 'annual' ? 'bg-amber-500 text-black' : 'text-zinc-500'}`}>Annuel</button>
                      </div>
                    )}
                    <input autoFocus className="w-full bg-black/50 border border-white/10 rounded-chip p-6 outline-none focus:border-emerald-500 font-bold text-lg text-white" placeholder="Nom / Libellé" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} />
                    {modal.type === 'expense' && form.cat === 'fixed' && (
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-pink-300 pl-4">Jour de prélèvement (optionnel)</p>
                        <input type="text" inputMode="numeric" maxLength={2} aria-label="Jour de prélèvement" className="w-full bg-black/50 border border-white/10 rounded-chip p-5 outline-none focus:border-emerald-500 font-bold text-white" placeholder="ex. 5" value={form.day || ''} onChange={e => setForm({ ...form, day: e.target.value.replace(/[^0-9]/g, '') })} />
                        <p className="text-xs text-zinc-400 font-semibold pl-4 leading-snug">Sert au solde du compte joint. Vide = le 1er du mois (enveloppe manuelle).</p>
                      </div>
                    )}
                    {modal.type === 'expense' && form.cat === 'annual' && (
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-emerald-500 pl-4">Date de démarrage (optionnel)</p>
                        <input type="date" className="w-full bg-black/50 border border-white/10 rounded-chip p-5 outline-none focus:border-emerald-500 font-bold text-white [color-scheme:dark]" value={form.startDate || ''} onChange={e => setForm({ ...form, startDate: e.target.value })} />
                        <p className="text-xs text-zinc-400 font-semibold pl-4 leading-snug">Sans date : cumul rétroactif depuis janvier. Avec date : cumul à partir du mois choisi.</p>
                      </div>
                    )}
                  </div>
                )}

                {(modal.type === 'savings_transaction' || (modal.type === 'savings_advance' && !form.targetPending)) && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase text-zinc-500 pl-4">Compte Cible</p>
                    <div className="flex flex-wrap gap-2">
                      {savingsAccounts.filter(a => isMoneyAccount(a) && !(a.av?.ops || []).length).map(acc => (
                        <button type="button" key={acc.id} onClick={() => setForm({ ...form, targetAccount: acc.id })} className={`px-4 py-2 rounded-chip text-xs font-bold uppercase border ${form.targetAccount === acc.id ? 'bg-amber-500 border-amber-500 text-black' : 'border-zinc-800 text-zinc-500'}`}>{acc.name}</button>
                      ))}
                    </div>
                  </div>
                )}

                {modal.type === 'portfolio' && (
                  <div className="space-y-4">
                    <p className="text-[11px] font-semibold uppercase text-cyan-500 pl-2">Parts détenues par fonds</p>
                    {BOURSO_FUNDS.map(f => {
                      const shares = parseFloat(String(portfolioDraft[f.id] ?? '').replace(',', '.')) || 0;
                      const vl = vlMap[f.id]?.vl ?? null;
                      const managed = modal.data?.dcaPlan && f.id === modal.data.dcaPlan.fundId;
                      if (managed) {
                        const sh = DP.dcaStats(modal.data.dcaPlan.orders).shares;
                        return (
                          <div key={f.id} className="bg-lime-500/10 border border-lime-500/20 rounded-chip p-4 space-y-1">
                            <div className="flex justify-between items-baseline gap-2">
                              <span className="text-sm font-black italic uppercase text-zinc-200 leading-tight">{f.name}</span>
                              <span className="text-sm font-black italic text-lime-300 whitespace-nowrap">{vl ? Math.round(sh * vl).toLocaleString() + '€' : '—'}</span>
                            </div>
                            <p className="text-xs font-semibold text-lime-200/80">{sh.toLocaleString('fr-FR', { maximumFractionDigits: 4 })} parts · gérées par ton journal DCA (onglet Bourse)</p>
                          </div>
                        );
                      }
                      return (
                        <div key={f.id} className="bg-black/40 border border-white/10 rounded-chip p-4 space-y-2">
                          <div className="flex justify-between items-baseline gap-2">
                            <span className="text-sm font-black italic uppercase text-zinc-200 leading-tight">
                              {f.name}
                              {f.ticker && <span className="ml-1.5 text-[11px] not- font-semibold text-cyan-600 tracking-wider">ETF · {f.ticker}</span>}
                            </span>
                            <span className="text-[11px] font-mono text-zinc-500 whitespace-nowrap shrink-0">VL {vl ? vl.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '€' : (vlLoading ? '…' : '—')}</span>
                          </div>
                          <div className="flex items-center gap-3">
                            <input
                              type="text" inputMode="decimal"
                              className="flex-1 bg-black/50 border border-white/10 rounded-chip p-3 outline-none focus:border-cyan-500 font-bold text-white text-center"
                              placeholder="0"
                              value={portfolioDraft[f.id] ?? ''}
                              onChange={e => setPortfolioDraft({ ...portfolioDraft, [f.id]: e.target.value })}
                            />
                            <span className="text-[11px] font-semibold text-zinc-500 uppercase whitespace-nowrap">parts</span>
                            <span className="text-sm font-black italic text-cyan-500 whitespace-nowrap w-20 text-right">{vl ? Math.round(shares * vl).toLocaleString() + '€' : '—'}</span>
                          </div>
                        </div>
                      );
                    })}
                    <div className="bg-black/40 border border-white/10 rounded-chip p-4 space-y-2">
                      <span className="text-sm font-black italic uppercase text-zinc-200">Liquidités (non placées)</span>
                      <div className="flex items-center gap-3">
                        <input
                          type="text" inputMode="decimal"
                          className="flex-1 bg-black/50 border border-white/10 rounded-chip p-3 outline-none focus:border-cyan-500 font-bold text-white text-center"
                          placeholder="0"
                          value={portfolioDraft._cash ?? ''}
                          onChange={e => setPortfolioDraft({ ...portfolioDraft, _cash: e.target.value })}
                        />
                        <span className="text-sm font-black text-zinc-500">€</span>
                      </div>
                    </div>
                    <p className="text-xs text-zinc-400 font-semibold pl-2 leading-snug">Valeur = (parts × VL/cours) + liquidités, arrondie à l'euro. VL des fonds et cours des ETF récupérés automatiquement sur Boursorama.</p>
                  </div>
                )}

                {modal.type === 'dca_plan' && (() => {
                  const held = !dcaPlan ? (peaAccount?.holdings || []).find(h => h.fundId === DP.FUND_ID) : null;
                  return (
                    <div className="space-y-5">
                      {held && Number(held.shares) > 0 && (
                        <p className="text-xs font-bold text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-tile p-4 leading-snug">Ton PEA a déjà {Number(held.shares).toLocaleString('fr-FR', { maximumFractionDigits: 4 })} parts de Bourso Monde. À partir de maintenant, c'est ton journal qui fait foi : saisis les achats d'avant ton DCA avec « + Ordre » (date ancienne), sinon ces parts seront remplacées par celles du journal.</p>
                      )}
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-lime-400 pl-4">Versement programmé (et ses augmentations)</p>
                        {(form.dcaSteps || []).map(x => (
                          <div key={x.id} className="flex items-center gap-2">
                            <input type="month" aria-label="À partir de" value={x.from || ''} onChange={e => setForm({ ...form, err: '', dcaSteps: form.dcaSteps.map(y => (y.id === x.id ? { ...y, from: e.target.value } : y)) })} className="flex-1 min-w-0 bg-black/40 border border-white/10 rounded-chip px-3 py-3 font-bold outline-none focus:border-lime-500 text-white [color-scheme:dark]" />
                            <input type="text" inputMode="decimal" aria-label="Montant mensuel" placeholder="€ / mois" value={x.amount} onChange={e => setForm({ ...form, err: '', dcaSteps: form.dcaSteps.map(y => (y.id === x.id ? { ...y, amount: e.target.value } : y)) })} className="w-28 bg-black/40 border border-white/10 rounded-chip px-3 py-3 font-bold text-right outline-none focus:border-lime-500 text-white" />
                            {form.dcaSteps.length > 1 && <button type="button" aria-label="Retirer ce palier" onClick={() => setForm({ ...form, dcaSteps: form.dcaSteps.filter(y => y.id !== x.id) })} className="ib text-zinc-500 hover:text-red-500"><X size={16} /></button>}
                          </div>
                        ))}
                        <button type="button" onClick={() => setForm({ ...form, dcaSteps: [...(form.dcaSteps || []), { id: Date.now(), from: btcToday.slice(0, 7), amount: '' }] })} className="w-full py-3 rounded-chip border border-dashed border-lime-500/40 text-lime-400 text-[11px] font-semibold uppercase">+ J'augmente mon DCA</button>
                        <p className="text-[11px] font-semibold text-zinc-500 pl-4 leading-snug">La 1re ligne = le mois de ton premier versement. Chaque ligne = « à partir de ce mois, X € par mois ».</p>
                      </div>
                      <div className="bg-black/30 border border-white/5 rounded-tile p-4 space-y-1 text-xs font-semibold text-zinc-300 leading-relaxed">
                        <p className="text-[11px] uppercase tracking-widest text-lime-400">Ce qui se fait tout seul</p>
                        <p>Chaque mois, dès que la VL du {DP.EXEC_DAY} (ou du jour ouvré suivant) est publiée, l'ordre s'ajoute au journal au prix réel, y compris pour les mois passés depuis le début. Tu peux le corriger avec ton relevé Boursorama ou le supprimer (mois sauté).</p>
                        <p>Les parts de Bourso Monde de ton PEA suivent le journal : la valeur dans Épargne se met à jour seule.</p>
                      </div>
                      {form.err && <p className="text-sm font-bold text-red-400 pl-2">{form.err}</p>}
                    </div>
                  );
                })()}
                {modal.type === 'av_setup' && (
                  <div className="space-y-5">
                    <div className="space-y-2">
                      <p className="text-[11px] font-semibold uppercase text-cyan-400 pl-4">Date d'ouverture du contrat</p>
                      <input type="date" max={btcToday} aria-label="Date d'ouverture" value={form.openedOn || ''} onChange={e => setForm({ ...form, openedOn: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-cyan-500 text-white [color-scheme:dark]" />
                      <p className="text-xs text-zinc-400 font-semibold pl-4 leading-snug">Elle fixe la date des 8 ans (fiscalité allégée sur les gains).</p>
                    </div>
                    {!(avAccount?.av?.ops || []).length && (
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-cyan-400 pl-4">Versé à l'ouverture (€, facultatif)</p>
                        <input type="text" inputMode="decimal" aria-label="Versé à l'ouverture" value={form.firstAmount ?? ''} onChange={e => setForm({ ...form, firstAmount: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-cyan-500 text-white" placeholder="ex. 10 000" />
                        <p className="text-xs text-zinc-400 font-semibold pl-4 leading-snug">Placé sur le {AV.EURO_FUND} BoursoBank. Les versements suivants se saisissent sur la page.</p>
                      </div>
                    )}
                    {avAccount && !(avAccount.av?.ops || []).length && Number(avAccount.balance) > 0 && (
                      <p className="text-xs font-semibold text-amber-200 bg-amber-500/10 border border-amber-500/20 rounded-tile p-4 leading-snug">Ta ligne « {avAccount.name} » affiche aujourd'hui {eurFmt(avAccount.balance)}. Dès la première opération saisie, son solde sera calculé à partir du journal (versements, rendements, arbitrages, rachats).</p>
                    )}
                    {form.err && <p className="text-sm font-bold text-red-400 pl-2">{form.err}</p>}
                  </div>
                )}
                {modal.type === 'av_op' && (() => {
                  const t = form.avType;
                  const by = avView?.stats.bySupport || {};
                  const withMoney = Object.keys(by).filter(k => by[k] > 0);
                  const chips = (list, key) => (
                    <div className="flex flex-wrap gap-2">
                      {list.map(x => (
                        <button type="button" key={x} onClick={() => setForm({ ...form, [key]: x, err: '' })} className={`px-4 py-2 rounded-chip text-xs font-bold border ${form[key] === x ? 'bg-cyan-500 border-cyan-500 text-black' : 'border-zinc-800 text-zinc-400'}`}>{x}{by[x] ? ` · ${eurFmt(by[x])}` : ''}</button>
                      ))}
                    </div>
                  );
                  const label = (txt) => <p className="text-[11px] font-semibold uppercase text-cyan-400 pl-4">{txt}</p>;
                  const input = 'w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-cyan-500 text-white';
                  return (
                    <div className="space-y-5">
                      {!modal.data?.editId && (
                        <div className="grid grid-cols-4 gap-1 bg-black/50 p-1 rounded-chip">
                          {[['versement', 'Versement'], ['interets', 'Rendement'], ['arbitrage', 'Arbitrage'], ['rachat', 'Rachat']].map(([k, l]) => (
                            <button type="button" key={k} onClick={() => setForm({ ...form, avType: k, err: '' })} className={`py-3 rounded-chip text-[11px] font-black uppercase ${t === k ? 'bg-cyan-500 text-black' : 'text-zinc-500'}`}>{l}</button>
                          ))}
                        </div>
                      )}
                      {t === 'interets' && <p className="text-xs font-semibold text-cyan-100/90 bg-cyan-500/10 border border-cyan-500/20 rounded-tile p-4 leading-snug">En janvier, BoursoBank crédite les intérêts de l'année passée. Recopie le montant <b>net</b> (après prélèvements sociaux) affiché dans les opérations du contrat, et le taux s'il est annoncé.</p>}
                      <div className="space-y-2">
                        {label(t === 'interets' ? 'Date du crédit' : "Date de l'opération")}
                        <input type="date" max={btcToday} aria-label="Date" value={form.date || ''} onChange={e => setForm({ ...form, date: e.target.value, err: '' })} className={`${input} [color-scheme:dark]`} />
                      </div>
                      <div className="space-y-2">
                        {label({ versement: 'Montant versé (€)', interets: 'Intérêts nets crédités (€)', arbitrage: 'Montant arbitré (€)', rachat: 'Montant retiré (€)' }[t])}
                        <input type="text" inputMode="decimal" aria-label="Montant" value={form.amount ?? ''} onChange={e => setForm({ ...form, amount: e.target.value, err: '' })} className={input} />
                      </div>
                      {t === 'interets' && (
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-2">{label('Année rémunérée')}<input type="text" inputMode="numeric" maxLength={4} aria-label="Année rémunérée" value={form.year ?? ''} onChange={e => setForm({ ...form, year: e.target.value.replace(/[^0-9]/g, ''), err: '' })} className={input} /></div>
                          <div className="space-y-2">{label('Taux servi (%)')}<input type="text" inputMode="decimal" aria-label="Taux servi" placeholder="facultatif" value={form.rate ?? ''} onChange={e => setForm({ ...form, rate: e.target.value, err: '' })} className={input} /></div>
                        </div>
                      )}
                      {(t === 'versement' || t === 'rachat') && avSupports.length > 1 && (
                        <div className="space-y-2">{label('Support')}{chips(t === 'rachat' ? withMoney : avSupports, 'support')}</div>
                      )}
                      {t === 'arbitrage' && (
                        <>
                          <div className="space-y-2">{label('Depuis')}{chips(withMoney.length ? withMoney : [AV.EURO_FUND], 'from')}</div>
                          <div className="space-y-2">
                            {label('Vers')}
                            {avSupports.filter(x => x !== form.from).length > 0 && chips(avSupports.filter(x => x !== form.from), 'to')}
                            <input type="text" aria-label="Support d'arrivée" placeholder="Nom du support (ex. ETF Monde)" value={form.to ?? ''} onChange={e => setForm({ ...form, to: e.target.value, err: '' })} className={input} />
                          </div>
                        </>
                      )}
                      <div className="space-y-2">{label('Note (facultatif)')}<input type="text" aria-label="Note" value={form.note ?? ''} onChange={e => setForm({ ...form, note: e.target.value, err: '' })} className={input} /></div>
                      {form.err && <p className="text-sm font-bold text-red-400 pl-2">{form.err}</p>}
                    </div>
                  );
                })()}
                {modal.type === 'dca_order' && (() => {
                  const eurN = toNum(form.eur), shN = toNum(form.shares);
                  const vlDay = fundVlOn(form.date || btcToday);
                  const pend = dcaView?.pending;
                  const autoParts = (form.date || '').slice(0, 7) === btcToday.slice(0, 7) && pend ? { dca: 0, renfort: eurN, libre: 0 } : { dca: 0, renfort: 0, libre: eurN };
                  const parts = form.partsManual
                    ? { dca: toNum(form.pDca) || 0, renfort: toNum(form.pRenfort) || 0, libre: Math.round((eurN - (toNum(form.pDca) || 0) - (toNum(form.pRenfort) || 0)) * 100) / 100 }
                    : autoParts;
                  const field = (k, lbl, mode = 'decimal') => (
                    <div key={k} className="space-y-2">
                      <p className="text-[11px] font-semibold uppercase text-lime-400 pl-4">{lbl}</p>
                      <input type="text" inputMode={mode} value={form[k] ?? ''} onChange={e => setForm({ ...form, [k]: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-lime-500 text-white" />
                    </div>
                  );
                  return (
                    <div className="space-y-5">
                      {modal.data?.auto && <p className="text-xs font-semibold text-lime-200 bg-lime-500/10 border border-lime-500/20 rounded-tile p-4 leading-snug">Ordre ajouté automatiquement au prix de la VL. Recopie les vrais chiffres de ton relevé : une fois enregistré, il ne sera plus jamais recalculé.</p>}
                      <div className="bg-lime-500/10 border border-lime-500/20 rounded-tile p-4 space-y-1 text-xs text-lime-100/90 font-semibold leading-snug">
                        <p className="text-[11px] uppercase tracking-widest text-lime-400">Où trouver ces chiffres</p>
                        <p>Boursorama → ton PEA → <b>Mouvements</b> : touche l'achat de Bourso Monde. Tu y trouves le <b>montant</b>, le <b>nombre de parts</b>, le <b>cours</b> (VL) et les <b>frais</b>.</p>
                      </div>
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-lime-400 pl-4">Date d'exécution</p>
                        <input type="date" max={btcToday} value={form.date || ''} onChange={e => setForm({ ...form, date: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-lime-500 text-white [color-scheme:dark]" />
                      </div>
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-lime-400 pl-4">Compte pour le mois de</p>
                        <input type="month" max={btcToday.slice(0, 7)} value={form.month || (form.date || '').slice(0, 7)} onChange={e => setForm({ ...form, month: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-lime-500 text-white [color-scheme:dark]" />
                      </div>
                      {field('eur', 'Montant investi (€)')}
                      <div className="space-y-2">
                        {field('shares', 'Parts reçues')}
                        {vlDay && eurN > 0 && <button type="button" onClick={() => setForm({ ...form, shares: String(Math.round(eurN / vlDay * 10000) / 10000), err: '' })} className="text-[11px] font-semibold text-lime-300 pl-4">VL du {(form.date || '').split('-').reverse().join('/')} : {vlDay.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} € → {(Math.round(eurN / vlDay * 10000) / 10000).toLocaleString('fr-FR')} parts (toucher pour remplir)</button>}
                      </div>
                      {field('fee', 'Frais (€, facultatif)')}
                      {eurN > 0 && shN > 0 && (
                        <div className="bg-black/30 border border-white/5 rounded-tile p-4 space-y-2">
                          <div className="flex justify-between items-center">
                            <p className="text-[11px] font-semibold uppercase text-zinc-500">Répartition {form.partsManual ? '(modifiée)' : '(automatique)'}</p>
                            {!form.partsManual && <button type="button" onClick={() => setForm({ ...form, partsManual: true, pDca: String(parts.dca), pRenfort: String(parts.renfort) })} className="text-[11px] font-semibold uppercase text-lime-300">Modifier</button>}
                          </div>
                          {form.partsManual ? (
                            <div className="space-y-2">
                              {[['pDca', 'DCA du mois'], ['pRenfort', 'Renfort krach']].map(([k, lbl]) => (
                                <div key={k} className="flex items-center justify-between gap-3">
                                  <span className="text-sm font-semibold text-zinc-300">{lbl}</span>
                                  <input type="text" inputMode="decimal" aria-label={lbl} value={form[k] ?? ''} onChange={e => setForm({ ...form, [k]: e.target.value, err: '' })} className="w-28 bg-black/40 border border-white/10 rounded-chip px-3 py-2 font-bold text-right outline-none focus:border-lime-500 text-white" />
                                </div>
                              ))}
                              <div className="flex justify-between text-sm font-semibold"><span className="text-zinc-300">En plus (libre)</span><span className={parts.libre < 0 ? 'text-red-400' : 'text-zinc-100'}>{eurFmt(parts.libre)}</span></div>
                            </div>
                          ) : (
                            Object.entries(parts).filter(([, x]) => x > 0).map(([k, x]) => (
                              <div key={k} className="flex justify-between text-sm font-semibold"><span className="text-zinc-300">{k === 'dca' ? 'DCA du mois' : k === 'renfort' ? `Renfort${pend ? ` (${pend.tier.label})` : ''}` : 'En plus (libre)'}</span><span className="text-zinc-100">{eurFmt(x)}</span></div>
                            ))
                          )}
                          <p className="text-xs font-semibold text-zinc-400">Prix payé : {(eurN / shN).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} € la part.</p>
                        </div>
                      )}
                      {form.err && <p className="text-sm font-bold text-red-400 pl-2">{form.err}</p>}
                    </div>
                  );
                })()}
                {modal.type === 'btc_plan' && (() => {
                  const market = btcMarket || btcAsset?.plan?.market || null;
                  const existing = btcAsset?.plan ? derivePlan(migratePlan(btcAsset.plan)) : null;
                  const qty = existing ? ordersStats(existing.orders).qty : 0;
                  const base = existing || migratePlan(newPlan({ dcaBase: 0, reserve: 0 }, 0, market));
                  const preview = { ...derivePlan(base), reserve: (toNum(form.reserveEur) || 0) + (toNum(form.reserveEurc) || 0), cycle: { ...base.cycle, buyBase: null } };
                  const sDone = form.sellDone || [];
                  const st = market ? sellTiers(preview, qty, market).filter(t => t.reached || sDone.includes(t.mult)) : [];
                  const toggle = (key, val) => {
                    const cur = form[key] || [];
                    setForm({ ...form, [key]: cur.includes(val) ? cur.filter(x => x !== val) : [...cur, val] });
                  };
                  return (
                    <div className="space-y-5">
                      {!existing && Number(btcAsset?.qty) > 0 && (
                        <div className="bg-amber-500/10 border border-amber-500/30 rounded-tile p-4 text-xs font-semibold text-amber-100 leading-snug">
                          Ton Bitcoin repart de zéro : à l'enregistrement, ta quantité actuelle ({btcFmt(btcAsset.qty)} BTC) est remplacée par le journal des ordres, vide au départ. Chaque achat saisi ensuite (« C'est fait » ou + Ordre) s'y ajoute, et ton PRU est calculé tout seul.
                        </div>
                      )}
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-orange-400 pl-4">Début de ton DCA</p>
                        <input type="month" max={btcToday.slice(0, 7)} value={form.startMonth || ''} onChange={e => setForm({ ...form, startMonth: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-orange-500 text-white [color-scheme:dark]" />
                        <p className="text-[11px] font-semibold text-zinc-500 pl-4 leading-snug">L'historique mois par mois part de là : chaque mois sans ordre s'affiche « à saisir ».</p>
                      </div>
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-orange-400 pl-4">DCA mensuel (et ses augmentations)</p>
                        {(form.dcaSteps || []).map(x => (
                          <div key={x.id} className="flex items-center gap-2">
                            <input type="month" aria-label="À partir de" value={x.from || ''} onChange={e => setForm({ ...form, err: '', dcaSteps: form.dcaSteps.map(y => (y.id === x.id ? { ...y, from: e.target.value } : y)) })} className="flex-1 min-w-0 bg-black/40 border border-white/10 rounded-chip px-3 py-3 font-bold outline-none focus:border-orange-500 text-white [color-scheme:dark]" />
                            <input type="text" inputMode="decimal" aria-label="Montant mensuel" placeholder="€ / mois" value={x.amount} onChange={e => setForm({ ...form, err: '', dcaSteps: form.dcaSteps.map(y => (y.id === x.id ? { ...y, amount: e.target.value } : y)) })} className="w-28 bg-black/40 border border-white/10 rounded-chip px-3 py-3 font-bold text-right outline-none focus:border-orange-500 text-white" />
                            {form.dcaSteps.length > 1 && <button type="button" aria-label="Retirer ce palier" onClick={() => setForm({ ...form, dcaSteps: form.dcaSteps.filter(y => y.id !== x.id) })} className="ib text-zinc-500 hover:text-red-500"><X size={16} /></button>}
                          </div>
                        ))}
                        <button type="button" onClick={() => setForm({ ...form, dcaSteps: [...(form.dcaSteps || []), { id: Date.now(), from: btcToday.slice(0, 7), amount: '' }] })} className="w-full py-3 rounded-chip border border-dashed border-orange-500/40 text-orange-400 text-[11px] font-semibold uppercase">+ J'augmente mon DCA</button>
                        <p className="text-[11px] font-semibold text-zinc-500 pl-4 leading-snug">Chaque ligne = « à partir de ce mois, X € par mois ». Les mois passés gardent le DCA de l'époque.</p>
                      </div>
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-orange-400 pl-4">Réserve actuelle pour les renforts</p>
                        <div className="grid grid-cols-2 gap-2">
                          {[['reserveEur', 'En € (Coinbase)'], ['reserveEurc', 'En EURC']].map(([k, lbl]) => (
                            <div key={k} className="space-y-1">
                              <p className="text-[11px] font-semibold text-zinc-500 pl-2">{lbl}</p>
                              <input type="text" inputMode="decimal" value={form[k] ?? ''} onChange={e => setForm({ ...form, [k]: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-4 py-3 font-bold outline-none focus:border-orange-500 text-white" />
                            </div>
                          ))}
                        </div>
                        <p className="text-[11px] font-semibold text-zinc-500 pl-4 leading-snug">Les euros viennent des mois en pause ou réduits, l'EURC de tes ventes. Cale ces deux montants sur ton compte Coinbase : ils font foi à partir d'aujourd'hui. Un renfort puise d'abord l'EURC, puis les euros.</p>
                      </div>
                      {st.length > 0 && (
                        <div className="space-y-2">
                          <p className="text-[11px] font-semibold uppercase text-orange-400 pl-4">Prises de profit déjà faites</p>
                          <p className="text-xs text-zinc-400 font-semibold pl-4 leading-snug">Coche celles que tu as déjà faites ou que tu choisis de sauter. Les renforts, eux, se déduisent de tes ordres : proposés quand le palier est atteint, faits dès qu'un ordre les porte.</p>
                          {st.map(t => ({ key: 'sellDone', val: t.mult, label: `Profit ×${t.mult} PRU (${eurFmt(t.price)})` })).map(({ key, val, label }) => {
                            const on = (form[key] || []).includes(val);
                            return (
                              <button type="button" key={`${key}-${val}`} onClick={() => toggle(key, val)} className={`w-full flex items-center justify-between px-5 py-4 rounded-chip border text-sm font-bold ${on ? 'border-orange-500/50 bg-orange-500/10 text-orange-200' : 'border-white/10 text-zinc-400'}`}>
                                <span>{label}</span>
                                <span className={`w-6 h-6 rounded-full border flex items-center justify-center ${on ? 'bg-orange-500 border-orange-500 text-black' : 'border-white/20'}`}>{on && <Check size={14} strokeWidth={3} />}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {form.err && <p className="text-sm font-bold text-red-400 pl-2">{form.err}</p>}
                      <p className="text-xs text-zinc-400 font-semibold pl-2 leading-snug">Les seuils sont fixés à l'avance et ne se modifient pas ici. Jauge = cours ÷ moyenne 300 jours : &lt; 0,6 Fond (×2 + toute la réserve), &lt; 0,7 Soldes profondes (×2 + 15 % de la réserve), &lt; 0,8 Soldes (×1,5 + 5 % de la réserve), jusqu'à 1,3 Normal, jusqu'à 1,8 Cher (×0,5), au-delà Euphorie (pause). Renforts à −40 / −55 / −70 % du plus haut ; profits à ×3 / ×5 / ×10 le PRU si la jauge ≥ 1,3, convertis en EURC. Coffre = la moitié de tes BTC, jamais vendue. Ton PRU vient du journal des ordres.</p>
                    </div>
                  );
                })()}

                {modal.type === 'btc_order' && (() => {
                  const { mode, editId } = modal.data || {};
                  const sell = form.side === 'sell';
                  const p = btcAsset?.plan ? derivePlan(migratePlan(btcAsset.plan)) : null;
                  const before = p ? ordersStats(p.orders) : null;
                  const r = btcOrderResult();
                  const after = r ? ordersStats(r.orders) : null;
                  const rAfter = r ? derivePlan(r) : null;
                  const head = editId ? 'Corriger un ordre'
                    : mode === 'advice' ? 'Conseil du moment'
                    : mode === 'dca' ? 'Valider un DCA'
                    : mode === 'pause' ? 'Pause du mois'
                    : mode === 'sell' ? 'Prise de profit' : 'Autre ordre';
                  const eurN = toNum(form.eur) || 0;
                  const auto = p && form.date ? categorize(p, btcCtx, { date: form.date, month: form.month || null, side: form.side, eur: eurN, excludeId: editId ?? null }) : null;
                  const parts = form.partsManual ? btcFormParts() : auto?.parts;
                  const isProfit = (parts?.profit || 0) > 0;
                  const active = before ? pockets(before.qty, { soldQty: before.soldQty }).active : 0;
                  const eatsVault = sell && !isProfit && toNum(form.btc) > active + 1e-12;
                  const PART_LBL = { dca: 'DCA du mois', renfort: 'Renfort', profit: 'Prise de profit', libre: 'Libre (hors plan)' };
                  const PART_CLR = { dca: 'text-orange-300', renfort: 'text-amber-300', profit: 'text-emerald-300', libre: 'text-zinc-300' };
                  const startManual = () => setForm({ ...form, partsManual: true, pDca: String(auto?.parts.dca || 0), pRenfort: String(auto?.parts.renfort || 0), pProfit: String(auto?.parts.profit || 0), err: '' });
                  const past = form.date && form.date.slice(0, 7) !== btcToday.slice(0, 7);
                  return (
                    <div className="space-y-5">
                      <p className="text-sm font-black italic uppercase text-orange-200 pl-2">{head}</p>
                      {!editId && mode === 'libre' && (
                        <div className="flex gap-2 bg-black/50 p-1 rounded-chip">
                          <button type="button" onClick={() => setForm({ ...form, side: 'buy', partsManual: false, err: '' })} className={`flex-1 py-3 rounded-chip text-xs font-black uppercase ${!sell ? 'bg-emerald-500 text-black' : 'text-zinc-500'}`}>Achat</button>
                          <button type="button" onClick={() => setForm({ ...form, side: 'sell', partsManual: false, err: '' })} className={`flex-1 py-3 rounded-chip text-xs font-black uppercase ${sell ? 'bg-red-500 text-black' : 'text-zinc-500'}`}>Vente</button>
                        </div>
                      )}
                      {mode !== 'pause' && (
                        <div className="bg-orange-500/10 border border-orange-500/20 rounded-tile p-4 space-y-2 text-xs text-orange-100/90 font-semibold leading-snug">
                          <p className="text-[11px] uppercase tracking-widest text-orange-400">Où trouver ces chiffres sur Coinbase</p>
                          <p>Ouvre <b>Bitcoin</b>, descends jusqu'à l'historique et touche {sell ? 'la vente' : "l'achat"}. Le détail affiche :</p>
                          {sell ? (
                            <p>• <b>€ encaissés</b> (frais déjà retirés), <b>BTC vendus</b> et <b>Frais</b>.</p>
                          ) : (
                            <p>• <b>Total payé</b> (frais compris), <b>BTC reçus</b> et <b>Frais</b>.</p>
                          )}
                          <p className="text-orange-100/60">{sell ? 'Une seule vente pour tout : la répartition profit / libre est faite pour toi.' : 'Un seul ordre pour tout : DCA, renfort et budget libre en plus sont répartis pour toi.'} Les cases sont pré-remplies avec le conseil et le cours du jour : remplace-les par les vrais chiffres.</p>
                        </div>
                      )}
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-orange-400 pl-4">Date de l'ordre</p>
                        <input type="date" max={btcToday} value={form.date || ''} onChange={e => setForm({ ...form, date: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-orange-500 text-white [color-scheme:dark]" />
                        {past && !sell && <p className="text-[11px] font-semibold text-zinc-400 pl-4 leading-snug">Ordre antérieur : il compte pour le DCA de son mois, avec la zone du marché de ce jour-là.</p>}
                      </div>
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-orange-400 pl-4">Compte pour le mois de</p>
                        <input type="month" max={btcToday.slice(0, 7)} value={form.month || (form.date || '').slice(0, 7)} onChange={e => setForm({ ...form, month: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-orange-500 text-white [color-scheme:dark]" />
                        <p className="text-[11px] font-semibold text-zinc-500 pl-4 leading-snug">Par défaut le mois de la date. Change-le si, par exemple, ton DCA de novembre est passé le 2 décembre.</p>
                      </div>
                      {mode !== 'pause' && [
                        ['eur', sell ? '€ encaissés (frais déduits)' : '€ payés (total, frais inclus)'],
                        ['btc', sell ? 'BTC vendus' : 'BTC reçus'],
                        ['fee', 'Frais Coinbase (€, facultatif)'],
                      ].map(([k, lbl]) => (
                        <div key={k} className="space-y-2">
                          <p className="text-[11px] font-semibold uppercase text-orange-400 pl-4">{lbl}</p>
                          <input type="text" inputMode="decimal" value={form[k] ?? ''} onChange={e => setForm({ ...form, [k]: e.target.value, err: '' })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-orange-500 text-white" />
                        </div>
                      ))}
                      {mode === 'pause' && (
                        <p className="text-sm font-semibold text-zinc-300 leading-relaxed pl-2">Ta stratégie a mis le DCA en pause ce mois-ci : tes {eurFmt(p?.dcaBase || 0)} partent en réserve. Tu les engageras quand le marché sera en soldes.</p>
                      )}

                      {eurN > 0 && parts && (
                        <div className="bg-black/30 border border-white/5 rounded-tile p-4 space-y-2">
                          <div className="flex justify-between items-center">
                            <p className="text-[11px] font-semibold uppercase text-zinc-500">Répartition {form.partsManual ? '(modifiée)' : '(automatique)'}</p>
                            {form.partsManual
                              ? <button type="button" onClick={() => setForm({ ...form, partsManual: false, err: '' })} className="text-[11px] font-semibold uppercase text-orange-400">Automatique</button>
                              : <button type="button" onClick={startManual} className="text-[11px] font-semibold uppercase text-orange-400">Modifier</button>}
                          </div>
                          {form.partsManual ? (
                            <div className="space-y-2">
                              {(sell ? [['pProfit', 'Prise de profit']] : [['pDca', 'DCA du mois'], ['pRenfort', 'Renfort']]).map(([k, lbl]) => (
                                <div key={k} className="flex items-center justify-between gap-3">
                                  <span className="text-sm font-semibold text-zinc-300">{lbl}</span>
                                  <input type="text" inputMode="decimal" value={form[k] ?? ''} onChange={e => setForm({ ...form, [k]: e.target.value, err: '' })} className="w-32 bg-black/40 border border-white/10 rounded-chip px-3 py-2 font-bold text-right outline-none focus:border-orange-500 text-white" />
                                </div>
                              ))}
                              <div className="flex items-center justify-between gap-3">
                                <span className="text-sm font-semibold text-zinc-300">Libre (le reste)</span>
                                <span className={`font-bold ${parts.libre < 0 ? 'text-red-400' : 'text-zinc-200'}`}>{eurFmt(parts.libre)}</span>
                              </div>
                            </div>
                          ) : (
                            Object.entries(parts).filter(([, v]) => v > 0).map(([k, v]) => (
                              <div key={k} className="flex justify-between text-sm font-semibold">
                                <span className={PART_CLR[k]}>{PART_LBL[k]}{k === 'renfort' && auto?.tiers.length ? ` (${auto.tiers.map(d => `−${Math.round(d * 100)} %`).join(', ')})` : ''}{k === 'profit' && auto?.mults.length ? ` (×${auto.mults.join(', ×')})` : ''}</span>
                                <span className="text-zinc-100">{eurFmt(v)}</span>
                              </div>
                            ))
                          )}
                        </div>
                      )}

                      {(() => {
                        const e = toNum(form.eur), b = toNum(form.btc);
                        if (!(b > 0) || !(e > 0)) return null;
                        const fee = String(form.fee ?? '').trim() === '' ? null : toNum(form.fee);
                        return (
                          <div className="bg-black/30 border border-white/5 rounded-tile p-4 space-y-1">
                            <p className="text-[11px] font-semibold uppercase text-zinc-500">Ton prix effectif</p>
                            <p className="text-lg font-black text-zinc-100">{eurFmt(e / b)} <span className="text-sm text-zinc-400">/ BTC, frais compris</span></p>
                            <p className="text-xs font-semibold text-zinc-400 leading-snug">{fee != null && fee >= 0 ? `Frais ${fee.toLocaleString('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })} € · ${(fee / e * 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} % du montant.` : "Frais non renseignés : recopie-les depuis le détail de l'ordre Coinbase pour les suivre au bilan."}</p>
                          </div>
                        );
                      })()}
                      {eatsVault && <p className="text-xs font-bold text-amber-300 pl-2 leading-snug">⚠ Cette vente dépasse ta part active ({btcFmt(active)} BTC) : elle entame ton coffre, la moitié qu'on garde quoi qu'il arrive.</p>}
                      {before && after && r && (
                        <div className="bg-black/30 border border-white/5 rounded-tile p-4 space-y-1 text-sm font-semibold text-zinc-300">
                          <p>Quantité : {btcFmt(before.qty)} → {btcFmt(after.qty)} BTC</p>
                          <p>PRU : {before.pru > 0 ? eurFmt(before.pru) : '—'} → {after.pru > 0 ? eurFmt(after.pru) : '—'}</p>
                          <p>Réserve : {eurFmt(p.reserve)} → {eurFmt(rAfter?.reserve)}</p>
                          <p className="text-xs text-zinc-500">dont € {eurFmt(p.reserveEur)} → {eurFmt(rAfter?.reserveEur)} · EURC {eurFmt(p.reserveEurc)} → {eurFmt(rAfter?.reserveEurc)}</p>
                        </div>
                      )}
                      {form.err && <p className="text-sm font-bold text-red-400 pl-2">{form.err}</p>}
                    </div>
                  );
                })()}

                {modal.type === 'realestate' && (
                  <div className="space-y-5">
                    {[
                      ['label', 'Nom du bien', 'text'],
                      ['amount', 'Valeur du bien (€)', 'decimal'],
                      ['apport', 'Apport / fonds propres (€)', 'decimal'],
                      ['releaseFees', "Frais de mainlevée d'hypothèque (€)", 'decimal'],
                    ].map(([k, lbl, mode]) => (
                      <div key={k} className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-violet-400 pl-4">{lbl}</p>
                        <input type="text" inputMode={mode} value={form[k] ?? ''} onChange={e => setForm({ ...form, [k]: e.target.value })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-violet-500/50" />
                      </div>
                    ))}
                    <p className="text-[11px] font-semibold uppercase text-zinc-500 pl-4 pt-2">Crédit</p>
                    <div className="grid grid-cols-2 gap-3">
                      {[
                        ['principal', 'Capital emprunté'],
                        ['rate', 'Taux annuel (%)'],
                        ['payment', 'Mensualité hors assur.'],
                        ['insurance', 'Assurance / mois'],
                        ['deferred', 'Mois de différé'],
                        ['months', "Nb d'échéances"],
                        ['iraFreeAfter', 'IRA gratuite après (échéances)'],
                      ].map(([k, lbl]) => (
                        <div key={k} className="space-y-1.5">
                          <p className="text-[11px] font-semibold uppercase text-zinc-500 pl-2 leading-tight">{lbl}</p>
                          <input type="text" inputMode="decimal" value={form[k] ?? ''} onChange={e => setForm({ ...form, [k]: e.target.value })} className="w-full bg-black/40 border border-white/10 rounded-chip px-4 py-3 font-bold text-sm outline-none focus:border-violet-500/50" />
                        </div>
                      ))}
                    </div>
                    <div className="space-y-2">
                      <p className="text-[11px] font-semibold uppercase text-zinc-500 pl-4">1re échéance (jour de prélèvement)</p>
                      <input type="date" value={form.firstDue ?? ''} onChange={e => setForm({ ...form, firstDue: e.target.value })} className="w-full bg-black/40 border border-white/10 rounded-chip px-5 py-4 font-bold outline-none focus:border-violet-500/50 [color-scheme:dark]" />
                    </div>
                    <p className="text-xs text-zinc-400 font-semibold pl-2 leading-snug">Le tableau d'amortissement est recalculé depuis ces paramètres. Les échéances sont comptées à partir de cette date, une par mois, le même jour. L'actif net déduit l'indemnité de remboursement anticipé (un semestre d'intérêts, plafonné à 3 % du restant dû) et les frais de mainlevée : c'est le net en poche si tu vendais aujourd'hui. Le loyer de marché est ce que coûterait le même logement en location, surtout pas la mensualité : une partie de celle-ci est du capital, donc de l'épargne. Les charges de propriétaire regroupent taxe foncière, charges de copropriété non récupérables et provision travaux. Les deux servent à dater le point où l'achat devient plus rentable que la location.</p>
                  </div>
                )}

                {(modal.type === 'add_crypto' || modal.type === 'edit_crypto') && (
                  <div className="space-y-5">
                    {modal.type === 'add_crypto' && (
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase text-orange-500 pl-2">Crypto</p>
                        <div className="flex flex-wrap gap-2">
                          {CRYPTOS.filter(c => !cryptoAssets.some(a => a.sym === c.sym) || c.sym === cryptoDraft.sym).map(c => (
                            <button type="button" key={c.sym} onClick={() => setCryptoDraft({ ...cryptoDraft, sym: c.sym })} className={`px-3 py-2 rounded-chip text-[11px] font-black uppercase border ${cryptoDraft.sym === c.sym ? 'bg-orange-500 border-orange-500 text-black' : 'border-zinc-800 text-zinc-500'}`}>{c.sym}</button>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="bg-black/40 border border-white/10 rounded-chip p-4 space-y-2">
                      <div className="flex justify-between items-center">
                        <span className="text-sm font-black italic uppercase text-zinc-200">{cryptoName(cryptoDraft.sym)}</span>
                        <span className="text-[11px] font-mono text-zinc-500">{cryptoPrices[cryptoDraft.sym]?.price ? cryptoPrices[cryptoDraft.sym].price.toLocaleString('fr-FR', { maximumFractionDigits: cryptoPrices[cryptoDraft.sym].price < 1 ? 6 : 2 }) + '€' : (cryptoLoading ? '…' : '—')}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <input
                          type="text" inputMode="decimal" autoFocus
                          className="flex-1 bg-black/50 border border-white/10 rounded-chip p-3 outline-none focus:border-orange-500 font-bold text-white text-center"
                          placeholder="Volume détenu"
                          value={cryptoDraft.qty ?? ''}
                          onChange={e => setCryptoDraft({ ...cryptoDraft, qty: e.target.value })}
                        />
                        <span className="text-sm font-black italic text-orange-500 whitespace-nowrap w-20 text-right">{cryptoPrices[cryptoDraft.sym]?.price ? Math.round((parseFloat(String(cryptoDraft.qty).replace(',', '.')) || 0) * cryptoPrices[cryptoDraft.sym].price).toLocaleString() + '€' : '—'}</span>
                      </div>
                    </div>
                    <p className="text-xs text-zinc-400 font-semibold pl-2 leading-snug">Valeur = volume × cours Coinbase (EUR), arrondie à l'euro.</p>
                  </div>
                )}

                {modal.type === 'bank' && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-widest text-emerald-400 pl-1">Vos virements · {totals.virement.toLocaleString()}€ chacun</p>
                    {(form.transfers || []).map((t, i) => (
                      <div key={t.id} className="flex items-center gap-2">
                        <input aria-label={`Nom du virement ${i + 1}`} placeholder={i === 0 ? 'Thomas' : 'Prénom'} value={t.name} onChange={e => setForm({ ...form, transfers: form.transfers.map(x => (x.id === t.id ? { ...x, name: e.target.value } : x)) })} className="flex-1 min-w-0 bg-black/50 border border-white/10 rounded-chip px-4 py-3 outline-none focus:border-emerald-500 font-bold text-white" />
                        <span className="text-xs font-semibold text-zinc-500">le</span>
                        <input aria-label={`Jour du virement ${i + 1}`} inputMode="numeric" maxLength={2} value={t.day} onChange={e => setForm({ ...form, transfers: form.transfers.map(x => (x.id === t.id ? { ...x, day: e.target.value.replace(/[^0-9]/g, '') } : x)) })} className="w-16 bg-black/50 border border-white/10 rounded-chip px-3 py-3 outline-none focus:border-emerald-500 font-bold text-white text-center" />
                      </div>
                    ))}
                    <p className="text-xs text-zinc-500 font-semibold leading-snug pb-3">Chaque virement s'ajoute tout seul le jour venu. Arrivé plus tôt ? Bouton « Reçu » sur le dashboard.</p>
                    <p className="text-sm text-zinc-300 font-semibold leading-snug">Solde affiché par ta banque aujourd'hui. L'app part de ce chiffre et applique ensuite chaque mouvement à sa date : virements, charges à leur jour de prélèvement, dépenses, recettes et avances.</p>
                    <p className="text-xs text-zinc-500 font-semibold leading-snug">Un écart plus tard ? Une recette ou une dépense de régularisation suffit, ou repars d'ici.</p>
                  </div>
                )}

                {modal.type !== 'portfolio' && modal.type !== 'btc_plan' && modal.type !== 'btc_order' && modal.type !== 'dca_plan' && modal.type !== 'dca_order' && modal.type !== 'av_setup' && modal.type !== 'av_op' && modal.type !== 'add_crypto' && modal.type !== 'edit_crypto' && modal.type !== 'rename_savings' && modal.type !== 'due_date' && !(modal.type === 'exceptional' && dueDraft.length > 0) && (
                  <div className="relative flex items-center gap-3">
                    <input type="text" inputMode="decimal" autoComplete="off" aria-label="Montant en euros" aria-invalid={!!formError} aria-describedby={formError ? 'amount-error' : undefined} className={`w-full bg-black/50 border rounded-chip p-6 outline-none focus:border-emerald-500 text-5xl font-black text-white text-center ${formError ? 'border-red-500/60' : 'border-white/10'}`} placeholder="0,00" value={form.amount} onChange={e => { setFormError(''); setForm({ ...form, amount: e.target.value }); }} />
                    {(modal.type === 'repay_partial' || modal.type === 'repay_savings_advance') && (
                      <button type="button" onClick={() => setForm({ ...form, amount: modal.data.amount })} className="px-4 py-8 bg-emerald-600/20 text-emerald-400 font-black uppercase text-xl rounded-chip border border-emerald-500/20 hover:bg-emerald-600/40 transition-colors">MAX</button>
                    )}
                  </div>
                )}
                {formError && <p id="amount-error" role="alert" className="text-sm font-bold text-red-400 text-center -mt-2">{formError}</p>}

                {modal.type === 'exceptional' && dueDraft.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setDueDraft([{ id: Date.now(), date: '', amount: form.amount || '' }])}
                    className="w-full py-4 rounded-chip border border-dashed border-amber-500/40 text-amber-500 font-black text-[11px] uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-amber-500/10 transition-colors">
                    <CalendarClock size={16} /> Prélèvement à venir ?
                  </button>
                )}

                {modal.type === 'savings_transaction' ? (
                  <div className="flex gap-4">
                    <button type="button" onClick={() => handleSavingsTransaction(true)} className="flex-1 py-6 rounded-tile bg-emerald-600 font-black text-xl uppercase shadow-xl">Dépôt</button>
                    <button type="button" onClick={() => handleSavingsTransaction(false)} className="flex-1 py-6 rounded-tile bg-red-600 font-black text-xl uppercase shadow-xl">Retrait</button>
                  </div>
                ) : modal.type === 'savings_advance' ? (
                  /* CORRECTION BOUTON "CRÉER AVANCE" */
                  <button type="button" onClick={handleSavingsAdvance} className="w-full py-6 rounded-tile bg-cyan-600 font-black text-xl uppercase shadow-xl">{form.targetPending ? "Ajouter à l'avance" : 'Créer Avance'}</button>
                ) : modal.type === 'portfolio' ? (
                  <button type="button" onClick={handlePortfolioSave} className="w-full py-6 rounded-tile bg-cyan-600 font-black text-xl uppercase shadow-xl">Enregistrer</button>
                ) : modal.type === 'due_date' ? (
                  <div className="flex flex-col gap-3">
                    <button type="button" onClick={handleDueSave} className="w-full py-6 rounded-tile bg-amber-600 font-black text-xl uppercase shadow-xl">Enregistrer</button>
                    <p className="text-xs text-zinc-400 font-semibold px-4 leading-snug text-center">Chaque échéance devient une dépense automatiquement le jour venu, puis disparaît de la liste. D'ici là, seul le graphe anticipe le creux.</p>
                    {dueList(modal.data || {}).length > 0 && (
                      <button type="button" onClick={() => clearDueDate(modal.data.id)} className="w-full py-4 rounded-tile font-black text-sm uppercase tracking-widest text-zinc-500 border border-white/10 hover:bg-white/5">Tout retirer</button>
                    )}
                  </div>
                ) : (modal.type === 'add_crypto' || modal.type === 'edit_crypto') ? (
                  <button type="button" onClick={handleCryptoSave} className="w-full py-6 rounded-tile bg-orange-600 font-black text-xl uppercase shadow-xl">{modal.type === 'edit_crypto' ? 'Enregistrer' : 'Ajouter'}</button>
                ) : modal.type === 'realestate' ? (
                  <button type="button" onClick={handleRealEstateSave} className="w-full py-6 rounded-tile bg-violet-600 font-black text-xl uppercase shadow-xl">Enregistrer</button>
                ) : modal.type === 'btc_plan' ? (
                  <button type="button" onClick={handleBtcPlanSave} className="w-full py-6 rounded-tile bg-orange-600 font-black text-xl uppercase shadow-xl">Enregistrer le plan</button>
                ) : modal.type === 'dca_plan' ? (
                  <button type="button" onClick={handleDcaPlanSave} className="w-full py-6 rounded-tile bg-lime-600 font-black text-xl uppercase shadow-xl">Enregistrer</button>
                ) : modal.type === 'av_setup' ? (
                  <button type="button" onClick={handleAvSetup} className="w-full py-6 rounded-tile bg-cyan-600 font-black text-xl uppercase shadow-xl">Enregistrer</button>
                ) : modal.type === 'av_op' ? (
                  <button type="button" onClick={handleAvOp} className="w-full py-6 rounded-tile bg-cyan-600 font-black text-xl uppercase shadow-xl">{modal.data?.editId ? 'Enregistrer' : { versement: 'Valider le versement', interets: 'Valider le rendement', arbitrage: "Valider l'arbitrage", rachat: 'Valider le rachat' }[form.avType] || 'Valider'}</button>
                ) : modal.type === 'dca_order' ? (
                  <button type="button" onClick={handleDcaOrderSave} className="w-full py-6 rounded-tile bg-lime-600 font-black text-xl uppercase shadow-xl">{modal.data?.editId ? 'Enregistrer' : "Valider l'achat"}</button>
                ) : modal.type === 'btc_order' ? (
                  <button type="button" onClick={handleBtcOrderSave} className="w-full py-6 rounded-tile bg-orange-600 font-black text-xl uppercase shadow-xl">{modal.data?.editId ? 'Enregistrer' : modal.data?.mode === 'pause' ? 'Valider la pause' : form.side === 'sell' ? 'Valider la vente' : "Valider l'achat"}</button>
                ) : (
                  <div className="flex flex-col gap-3">
                    <button type="submit" className={`w-full py-6 rounded-tile font-black text-xl uppercase tracking-tighter shadow-xl transition-all ${modal.type === 'exceptional' && dueDraft.length > 0 ? 'bg-amber-600' : (MODAL_CTA[modal.type]?.[1] || 'bg-emerald-600')}`}>{modal.type === 'exceptional' && dueDraft.length > 0 ? 'Programmer' : (modal.type === 'pending' && form.targetPending) ? "Ajouter à l'avance" : (MODAL_CTA[modal.type]?.[0] || 'Confirmer')}</button>
                    {(modal.type === 'repay_partial' || modal.type === 'repay_savings_advance') && (
                      <button type="button" onClick={handleAbsorb} className="w-full py-4 rounded-tile font-black text-sm uppercase tracking-widest text-amber-500 border border-amber-500/30 hover:bg-amber-500/10 flex items-center justify-center gap-2"><Flame size={16} /> Je l'absorbe</button>
                    )}
                  </div>
                )}
              </form>
              )}
            </MotionDiv>
          </div>
        )}
        </AnimatePresence>
        </MotionConfig>
        {/* ANNULER : dernière suppression / absorption, réversible 5 s */}
        <div aria-live="polite" className="fixed left-1/2 -translate-x-1/2 bottom-32 w-[92%] max-w-sm z-[160] pointer-events-none">
          {undo && (
            <div key={undo.at} role="status" className="pointer-events-auto flex items-center justify-between gap-3 bg-zinc-100 text-zinc-900 rounded-chip pl-4 pr-1 py-1 shadow-2xl">
              <span className="text-sm font-bold leading-snug truncate">{undo.label}</span>
              <button onClick={handleUndo} className="shrink-0 min-h-[44px] px-4 rounded-chip text-emerald-700 font-black">Annuler</button>
            </div>
          )}
        </div>
        {/* NAV BAR : un onglet par entrée de TABS (44 px min.), pastille qui glisse sous l'onglet actif (transform seul) */}
        <nav aria-label="Onglets" className="fixed bottom-8 left-1/2 -translate-x-1/2 w-[95%] max-w-sm bg-zinc-900/80 backdrop-blur-3xl border border-white/10 p-2 rounded-card z-50 shadow-2xl">
          <div className="relative grid" style={{ gridTemplateColumns: `repeat(${TABS.length}, minmax(0, 1fr))` }}>
            {tabIndex >= 0 && <span
              aria-hidden="true"
              className="nav-pill absolute inset-y-0 left-0 rounded-tile pointer-events-none"
              style={{ width: `${100 / TABS.length}%`, transform: `translateX(${tabIndex * 100}%)`, '--pc': tabColor(TABS[tabIndex]) }}
            />}
            {TABS.map(tab => {
              const TabIcon = tab.Icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => goTab(tab.id)}
                  aria-label={tab.label}
                  aria-current={activeTab === tab.id ? 'page' : undefined}
                  className="relative h-12 flex items-center justify-center rounded-tile text-zinc-500"
                  style={activeTab === tab.id ? { color: tabColor(tab) } : undefined}
                >
                  <TabIcon size={22} strokeWidth={2.75} />
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </div>
  );
}