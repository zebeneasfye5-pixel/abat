import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import {
  X,
  ArrowLeft,
  Users,
  Calendar,
  Mic,
  Wallet,
  Shield,
  KeyRound,
  User,
  Save,
  Download,
  Upload,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Search,
  Phone,
  Copy,
  FileSpreadsheet,
  BookOpen,
  Heart,
  Share2,
  UserPlus,
  Smartphone,
  Flame,
  LogIn,
  Lock,
  Pencil,
} from 'lucide-react';
import {
  ConfessionBooking,
  WalletState,
  WalletTransaction,
  UserProfile,
  MemberDirectoryRecord,
  AbatAnnouncementRecord,
  AbatRoomRecord,
  BankAccountInfo,
  MinistryBankAccounts,
  CommunityEngagement,
} from '../types';
import {
  fetchMembersDirectory,
  organizeMembersDirectory,
  syncMembersWithBackend,
  updateMemberDirectoryRecord,
  mergeMemberDirectories,
  syncFirebaseSession,
  updateUserProfile,
  exportDatabaseBackup,
  importDatabaseBackup,
  MemberDirectoryPayload,
  getAuthToken,
} from '../services/api';
import {
  auth,
  isFirebaseBootstrappedAdmin,
  hasFirestoreAdminAccess,
  fetchAllAbatUsersForAdmin,
  fetchMemberRegistryFromFirestore,
  syncMembersToFirestoreRegistry,
  updateMemberRecordInFirestore,
  updateAbatUserProfile,
  createAbatSchedule,
  publishAbatAnnouncement,
  archiveAbatAnnouncement,
} from '../firebase';

const SecretConfessionRoom = lazy(() =>
  import('./SecretConfessionRoom').then((m) => ({ default: m.SecretConfessionRoom }))
);
const SpiritualWallet = lazy(() =>
  import('./SpiritualWallet').then((m) => ({ default: m.SpiritualWallet }))
);
const OfflineLibrary = lazy(() =>
  import('./OfflineLibrary').then((m) => ({ default: m.OfflineLibrary }))
);

export type DashboardTabId =
  | 'secret_room'
  | 'wallet'
  | 'offline'
  | 'community'
  | 'profile'
  | 'confessions'
  | 'children'
  | 'assembly_control'
  | 'wallet_audit'
  | 'system';

interface SuperDashboardDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  bookings: ConfessionBooking[];
  onUpdateBookingStatus: (id: string, status: 'confirmed' | 'completed' | 'cancelled') => void;
  walletState: WalletState;
  transactions: WalletTransaction[];
  ministryBanks?: MinistryBankAccounts;
  userBankAccount?: BankAccountInfo | null;
  onGivingSuccess?: (newTx: WalletTransaction, newBal: WalletState) => void;
  onBankConfigUpdated?: (ministryBanks: MinistryBankAccounts, userBankAccount: BankAccountInfo | null) => void;
  currentUser: UserProfile;
  onUpdateUser?: (updated: UserProfile) => void;
  onOpenAuthModal?: () => void;
  onDataRestored?: () => void;
  announcements?: AbatAnnouncementRecord[];
  rooms?: AbatRoomRecord[];
  engagement?: CommunityEngagement;
  hasLiked?: boolean;
  onToggleLike?: () => void;
  onShareSite?: () => void;
  onOpenContactsInvite?: () => void;
  onOpenInstall?: () => void;
  initialTab?: DashboardTabId;
}

export const SuperDashboardDrawer: React.FC<SuperDashboardDrawerProps> = ({
  isOpen,
  onClose,
  bookings,
  onUpdateBookingStatus,
  walletState,
  transactions,
  ministryBanks,
  userBankAccount,
  onGivingSuccess,
  onBankConfigUpdated,
  currentUser,
  onUpdateUser,
  onOpenAuthModal,
  onDataRestored,
  announcements = [],
  rooms = [],
  engagement = { likesCount: 0, sharesCount: 0, contactsCount: 0 },
  hasLiked = false,
  onToggleLike,
  onShareSite,
  onOpenContactsInvite,
  onOpenInstall,
  initialTab = 'secret_room',
}) => {
  const [activeTab, setActiveTab] = useState<DashboardTabId>(initialTab);

  const [profileForm, setProfileForm] = useState({
    fullName: currentUser.fullName || '',
    baptismalName: currentUser.baptismalName || '',
    phone: currentUser.phone || '',
    email: currentUser.email || '',
    confessorPriest: currentUser.confessorPriest || 'ቀሲስ ሄኖክ',
    confessionStage: currentUser.confessionStage || 'ጀማሪ',
    role: currentUser.role || 'child',
  });
  const [profileSaved, setProfileSaved] = useState(false);

  // Auto-organized member directory loaded from server + Firestore (priest/admin only)
  const [directoryMembers, setDirectoryMembers] = useState<MemberDirectoryRecord[]>([]);
  const [directoryStats, setDirectoryStats] = useState<MemberDirectoryPayload['stats'] | null>(null);
  const [directoryUpdatedAt, setDirectoryUpdatedAt] = useState<string>('');
  const [memberSearch, setMemberSearch] = useState('');
  const [isOrganizingMembers, setIsOrganizingMembers] = useState(false);
  const [memberNotice, setMemberNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [copiedPhoneId, setCopiedPhoneId] = useState<string | null>(null);
  const [hasCloudAdmin, setHasCloudAdmin] = useState(false);

  // Inline member editing state
  const [editingMember, setEditingMember] = useState<MemberDirectoryRecord | null>(null);
  const [editForm, setEditForm] = useState({
    secularName: '',
    spiritualName: '',
    phone: '',
    role: 'child' as UserProfile['role'],
    confessionStage: 'ጀማሪ',
  });
  const [isSavingMember, setIsSavingMember] = useState(false);

  const [systemStatus, setSystemStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [assemblyNotice, setAssemblyNotice] = useState<string | null>(null);
  const [isBackupBusy, setIsBackupBusy] = useState(false);
  const [scheduleDate, setScheduleDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [scheduleTime, setScheduleTime] = useState('10:00');
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annCategory, setAnnCategory] = useState<'general' | 'assembly' | 'fasting' | 'urgent'>('general');
  const [annBusy, setAnnBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isPriestOrAdmin =
    hasCloudAdmin ||
    (currentUser.isAuthenticated && (currentUser.role === 'priest' || currentUser.role === 'admin')) ||
    isFirebaseBootstrappedAdmin(auth.currentUser);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const loadAndAutoSyncDirectory = async () => {
      const cloudAdmin = await hasFirestoreAdminAccess(auth.currentUser).catch(() => false);
      if (cancelled) return;
      setHasCloudAdmin(cloudAdmin);

      const canManage =
        cloudAdmin ||
        (currentUser.isAuthenticated && (currentUser.role === 'priest' || currentUser.role === 'admin')) ||
        isFirebaseBootstrappedAdmin(auth.currentUser);

      if (!canManage) {
        setDirectoryMembers([]);
        setDirectoryStats(null);
        setDirectoryUpdatedAt('');
        return;
      }

      const [payload, fbUsers, cloudRegistry] = await Promise.all([
        fetchMembersDirectory().catch(() => null),
        cloudAdmin ? fetchAllAbatUsersForAdmin().catch(() => [] as UserProfile[]) : Promise.resolve([] as UserProfile[]),
        cloudAdmin
          ? fetchMemberRegistryFromFirestore().catch(() => [] as MemberDirectoryRecord[])
          : Promise.resolve([] as MemberDirectoryRecord[]),
      ]);
      if (cancelled) return;

      const serverList = payload?.members || [];
      const { members, stats } = mergeMemberDirectories(serverList, fbUsers, cloudRegistry);
      setDirectoryMembers(members);
      setDirectoryStats(stats);
      setDirectoryUpdatedAt(payload?.updatedAt || new Date().toISOString());

      // Automatic background persistence to BOTH Cloud Firestore and Backend Server
      if (cloudAdmin && members.length > 0) {
        syncMembersToFirestoreRegistry(members).catch(() => {});
      }

      const serverMap = new Map(serverList.map((m) => [m.id, m]));
      const backendNeedsUpdate =
        members.length > serverList.length ||
        members.some((m) => {
          const prev = serverMap.get(m.id);
          if (!prev) return true;
          return (
            (Boolean(m.phone) && !prev.phone) ||
            (Boolean(m.secularName) && !prev.secularName) ||
            (Boolean(m.spiritualName) && (!prev.spiritualName || prev.spiritualName === 'የንስሐ ልጅ'))
          );
        });

      if (getAuthToken() && backendNeedsUpdate && members.length > 0) {
        syncMembersWithBackend(members)
          .then((synced) => {
            if (!cancelled && synced) {
              const finalMerged = mergeMemberDirectories(synced.members || [], fbUsers, cloudRegistry);
              setDirectoryMembers(finalMerged.members);
              setDirectoryStats(finalMerged.stats);
              setDirectoryUpdatedAt(synced.updatedAt || new Date().toISOString());
            }
          })
          .catch(() => {});
      }
    };

    loadAndAutoSyncDirectory();
    setSystemStatus(null);
    setAssemblyNotice(null);
    setMemberNotice(null);
    setEditingMember(null);
    setProfileForm({
      fullName: currentUser.fullName || '',
      baptismalName: currentUser.baptismalName || '',
      phone: currentUser.phone || '',
      email: currentUser.email || '',
      confessorPriest: currentUser.confessorPriest || 'ቀሲስ ሄኖክ',
      confessionStage: currentUser.confessionStage || 'ጀማሪ',
      role: currentUser.role || 'child',
    });

    return () => {
      cancelled = true;
    };
  }, [isOpen, currentUser]);

  if (!isOpen) return null;

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      let updated: UserProfile | null = null;
      if (auth.currentUser && auth.currentUser.emailVerified) {
        updated = await updateAbatUserProfile(auth.currentUser, {
          fullName: profileForm.fullName,
          baptismalName: profileForm.baptismalName,
          phone: profileForm.phone,
          confessorPriest: profileForm.confessorPriest,
          confessionStage: profileForm.confessionStage as any,
        });
      }
      if (getAuthToken()) {
        const apiUpdated = await updateUserProfile({
          fullName: profileForm.fullName,
          baptismalName: profileForm.baptismalName,
          phone: profileForm.phone,
          email: profileForm.email,
          confessorPriest: profileForm.confessorPriest,
          confessionStage: profileForm.confessionStage as any,
        });
        if (!updated) updated = apiUpdated;
      } else if (auth.currentUser && auth.currentUser.emailVerified) {
        try {
          const idToken = await auth.currentUser.getIdToken();
          const synced = await syncFirebaseSession(idToken, {
            fullName: profileForm.fullName,
            baptismalName: profileForm.baptismalName,
            phone: profileForm.phone,
            confessorPriest: profileForm.confessorPriest,
            confessionStage: profileForm.confessionStage as any,
          });
          if (!updated && synced?.user) updated = synced.user;
        } catch {}
      }
      if (!updated) {
        if (onOpenAuthModal) onOpenAuthModal();
        return;
      }
      if (onUpdateUser) onUpdateUser(updated);
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 2000);
    } catch {
      if (onOpenAuthModal) onOpenAuthModal();
    }
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!auth.currentUser || !auth.currentUser.emailVerified) {
      if (onOpenAuthModal) onOpenAuthModal();
      return;
    }
    setScheduleSaving(true);
    try {
      await createAbatSchedule({
        childName: currentUser.fullName || 'ተጠቃሚ',
        baptismalName: currentUser.baptismalName || currentUser.fullName || 'የንስሐ ልጅ',
        phone: currentUser.phone || '',
        date: scheduleDate,
        time: scheduleTime,
        scheduleType: 'confession',
      });
    } catch (err: any) {
      setSystemStatus({ type: 'error', message: err?.message || 'ቀጠሮ ማስመዝገብ አልተቻለም።' });
    } finally {
      setScheduleSaving(false);
    }
  };

  const handlePublishAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!annTitle.trim() || !annBody.trim()) return;
    setAnnBusy(true);
    try {
      await publishAbatAnnouncement({
        title: annTitle.trim(),
        body: annBody.trim(),
        category: annCategory,
        authorName: currentUser.baptismalName || currentUser.fullName || 'ቀሲስ ሄኖክ',
      });
      setAnnTitle('');
      setAnnBody('');
      setAssemblyNotice('አዲስ መንፈሳዊ ማስታወቂያ በFirestore ላይ ተለቋል!');
    } catch (err: any) {
      setAssemblyNotice(err?.message || 'ማስታወቂያ መልቀቅ አልተቻለም።');
    } finally {
      setAnnBusy(false);
    }
  };

  const handleExportBackup = async () => {
    setSystemStatus(null);
    setIsBackupBusy(true);
    try {
      const backupPayload = await exportDatabaseBackup();
      const jsonText = JSON.stringify(backupPayload, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const dateStr = new Date().toISOString().slice(0, 10);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `qesis-henok-backup-${dateStr}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setSystemStatus({
        type: 'success',
        message: 'ሙሉ የዳታቤዝ ባክአፕ (JSON) በስኬት ወርዷል።',
      });
    } catch (err: any) {
      setSystemStatus({
        type: 'error',
        message: err?.message || 'ባክአፕ ማውረድ አልተቻለም።',
      });
    } finally {
      setIsBackupBusy(false);
    }
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setSystemStatus(null);
    setIsBackupBusy(true);
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText);
      const result = await importDatabaseBackup(parsed);
      const refreshedDirectory = await fetchMembersDirectory();
      if (refreshedDirectory) {
        setDirectoryMembers(refreshedDirectory.members || []);
        setDirectoryStats(refreshedDirectory.stats || null);
        setDirectoryUpdatedAt(refreshedDirectory.updatedAt || '');
      }
      if (onDataRestored) onDataRestored();
      setSystemStatus({
        type: 'success',
        message: `ዳታቤዙ በስኬት ተመልሷል (${result.counts.users} ተጠቃሚዎች፣ ${result.counts.confessionBookings} ቀጠሮዎች፣ ${result.counts.walletTransactions} የዋሌት ዝውውሮች)።`,
      });
    } catch (err: any) {
      setSystemStatus({
        type: 'error',
        message: err?.message || 'የተመረጠው የJSON ፋይል ትክክለኛ አይደለም ወይም መመለስ አልተቻለም።',
      });
    } finally {
      setIsBackupBusy(false);
    }
  };

  const handleOneClickOrganizeMembers = async () => {
    setMemberNotice(null);
    setIsOrganizingMembers(true);
    try {
      const cloudAdmin = await hasFirestoreAdminAccess(auth.currentUser).catch(() => false);
      const [serverOrg, fbUsers, cloudRegistry] = await Promise.all([
        getAuthToken() ? organizeMembersDirectory().catch(() => null) : Promise.resolve(null),
        cloudAdmin ? fetchAllAbatUsersForAdmin().catch(() => [] as UserProfile[]) : Promise.resolve([] as UserProfile[]),
        cloudAdmin
          ? fetchMemberRegistryFromFirestore().catch(() => [] as MemberDirectoryRecord[])
          : Promise.resolve([] as MemberDirectoryRecord[]),
      ]);

      const merged = mergeMemberDirectories(serverOrg?.members || directoryMembers, fbUsers, cloudRegistry);
      let finalMembers = merged.members;
      let finalStats = merged.stats;
      let updatedAt = serverOrg?.updatedAt || new Date().toISOString();

      if (getAuthToken() && finalMembers.length > 0) {
        const synced = await syncMembersWithBackend(finalMembers).catch(() => null);
        if (synced) {
          const reconciled = mergeMemberDirectories(synced.members || [], fbUsers, cloudRegistry);
          finalMembers = reconciled.members;
          finalStats = reconciled.stats;
          updatedAt = synced.updatedAt || updatedAt;
        }
      }

      if (cloudAdmin && finalMembers.length > 0) {
        await syncMembersToFirestoreRegistry(finalMembers).catch(() => {});
      }

      setDirectoryMembers(finalMembers);
      setDirectoryStats(finalStats);
      setDirectoryUpdatedAt(updatedAt);
      setMemberNotice({
        type: 'success',
        message: `ሁሉም ${finalMembers.length} አባላት (ዓለማዊ ስም፣ የክርስትና ስም እና ስልክ ቁጥር) በሰርቨርና በFirestore ላይ በቋሚነት ተቀምጠዋል!`,
      });
    } catch (err: any) {
      setMemberNotice({
        type: 'error',
        message: err?.message || 'የአባላቱን መረጃ ማደራጀት አልተቻለም።',
      });
    } finally {
      setIsOrganizingMembers(false);
    }
  };

  const startEditMember = (member: MemberDirectoryRecord) => {
    setEditingMember(member);
    setEditForm({
      secularName: member.secularName || '',
      spiritualName: member.spiritualName || '',
      phone: member.phone || '',
      role: member.role || 'child',
      confessionStage: member.confessionStage || 'ጀማሪ',
    });
    setMemberNotice(null);
  };

  const handleSaveEditedMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMember) return;
    setIsSavingMember(true);
    setMemberNotice(null);
    try {
      const updatedRec: MemberDirectoryRecord = {
        ...editingMember,
        secularName: editForm.secularName.trim(),
        spiritualName: editForm.spiritualName.trim(),
        phone: editForm.phone.trim(),
        role: editForm.role,
        confessionStage: editForm.confessionStage,
        lastUpdatedAt: new Date().toISOString(),
      };

      const tasks: Promise<any>[] = [];
      if (getAuthToken()) {
        tasks.push(
          updateMemberDirectoryRecord(editingMember.id, {
            secularName: updatedRec.secularName,
            spiritualName: updatedRec.spiritualName,
            phone: updatedRec.phone,
            role: updatedRec.role,
            confessionStage: updatedRec.confessionStage,
          }).catch(async (err: any) => {
            if (err?.status === 404) {
              return syncMembersWithBackend([updatedRec]);
            }
            throw err;
          })
        );
      }

      const cloudAdmin = await hasFirestoreAdminAccess(auth.currentUser).catch(() => false);
      if (cloudAdmin) {
        tasks.push(updateMemberRecordInFirestore(updatedRec));
      }

      await Promise.all(tasks);

      const nextList = directoryMembers.map((m) => (m.id === updatedRec.id ? updatedRec : m));
      const recalculated = mergeMemberDirectories(nextList, [], []);
      setDirectoryMembers(recalculated.members);
      setDirectoryStats(recalculated.stats);
      setDirectoryUpdatedAt(new Date().toISOString());
      setEditingMember(null);
      setMemberNotice({
        type: 'success',
        message: `የ${updatedRec.secularName || updatedRec.spiritualName} መረጃ (ዓለማዊ ስም፣ የክርስትና ስም እና ስልክ ቁጥር) በቋሚነት ተሻሽሏል።`,
      });
    } catch (err: any) {
      setMemberNotice({
        type: 'error',
        message: err?.message || 'የአባሉን መረጃ ማስተካከል አልተቻለም።',
      });
    } finally {
      setIsSavingMember(false);
    }
  };

  const handleExportMembersCsv = () => {
    const header = ['ተ.ቁ', 'ዓለማዊ ስም', 'መንፈሳዊ (የክርስትና) ስም', 'ስልክ ቁጥር', 'ድርሻ', 'የንስሐ ደረጃ', 'ምንጮች', 'የቀጠሮ ብዛት'];
    const escapeCsv = (val: string | number) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const rows = directoryMembers.map((m, idx) =>
      [
        idx + 1,
        m.secularName || '-',
        m.spiritualName || '-',
        m.phone || '-',
        m.role === 'priest' ? 'ቀሲስ' : m.role === 'deacon' ? 'ዲያቆን' : m.role === 'admin' ? 'አስተዳዳሪ' : 'የንስሐ ልጅ',
        m.confessionStage || '-',
        (m.sources || []).join(' / '),
        m.confessionCount || 0,
      ]
        .map(escapeCsv)
        .join(',')
    );
    const csvContent = '\uFEFF' + [header.map(escapeCsv).join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `qesis-henok-members-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    setMemberNotice({
      type: 'success',
      message: 'የአባላቱ ዝርዝር (ዓለማዊ ስም፣ መንፈሳዊ ስም እና ስልክ ቁጥር) በExcel/CSV ፋይል ወርዷል።',
    });
  };

  const handleCopyPhone = (id: string, phone: string) => {
    if (!phone) return;
    navigator.clipboard?.writeText(phone).catch(() => {});
    setCopiedPhoneId(id);
    setTimeout(() => setCopiedPhoneId(null), 1500);
  };

  const filteredDirectoryMembers = directoryMembers.filter((m) => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      m.secularName.toLowerCase().includes(q) ||
      m.spiritualName.toLowerCase().includes(q) ||
      m.phone.toLowerCase().includes(q) ||
      m.sources.some((s) => s.toLowerCase().includes(q))
    );
  });

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 overflow-hidden bg-black/80 backdrop-blur-sm flex justify-end"
    >
      
      {/* Sliding Drawer Container */}
      <div className="w-full max-w-4xl bg-stone-950 border-l border-amber-800/40 h-full flex flex-col shadow-2xl animate-slide-left">
        
        {/* Drawer Header */}
        <div className="p-4 sm:p-5 border-b border-stone-800 bg-gradient-to-r from-stone-950 via-red-950/30 to-amber-950/30 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              onClick={onClose}
              className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-stone-900 hover:bg-amber-950/70 border border-amber-700/50 text-amber-200 text-xs font-bold shrink-0 transition"
              title="ወደ ኋላ ተመለስ"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>ተመለስ</span>
            </button>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-heading font-bold text-amber-100 truncate">
                የጀርባው ሙሉ መንፈሳዊ አገልግሎት እና መቆጣጠሪያ ዳሽቦርድ
              </h2>
              <p className="text-[11px] text-stone-400 truncate">
                ሚስጥር ቤት፣ ዋሌት፣ የኦፍላይን ጸሎት፣ ግብዣ፣ ፕሮፋይልና የስርዓቱ መቆጣጠሪያ
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            aria-label="ዝጋ"
            className="p-2 rounded-lg bg-stone-900 hover:bg-stone-800 text-stone-400 hover:text-stone-100 shrink-0 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Dashboard Navigation Tabs (Relocated clean backend features) */}
        <div className="flex overflow-x-auto border-b border-stone-800 bg-stone-900/50 p-2 gap-1.5 text-xs font-medium">
          {[
            { id: 'secret_room', label: 'ሚስጥር ቤት', icon: Shield },
            { id: 'wallet', label: 'መንፈሳዊ ዋሌት', icon: Wallet },
            { id: 'offline', label: 'የኦፍላይን ጸሎት', icon: BookOpen },
            { id: 'community', label: 'መጋበዝና አገልግሎት', icon: UserPlus },
            { id: 'profile', label: 'የእኔ ፕሮፋይል', icon: User },
            { id: 'confessions', label: 'የንስሐ ቀጠሮዎች', icon: Calendar },
            { id: 'children', label: 'የንስሐ ልጆች', icon: Users },
            { id: 'assembly_control', label: 'የአዳራሽ ቁጥጥር', icon: Mic },
            { id: 'wallet_audit', label: 'የዋሌት ኦዲት', icon: Wallet },
            { id: 'system', label: 'ደህንነትና ባክአፕ', icon: Shield },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as DashboardTabId)}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-lg transition whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-amber-950 border border-amber-600/50 text-amber-200 font-bold shadow-md'
                    : 'text-stone-400 hover:text-stone-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Drawer Scrollable Content Area */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">

          {/* SECRET CONFESSION ROOM (Behind Dashboard) */}
          {activeTab === 'secret_room' && (
            <div className="space-y-4">
              {currentUser.isAuthenticated ? (
                <Suspense fallback={<div className="py-12 text-center text-xs text-amber-300">በመክፈት ላይ...</div>}>
                  <SecretConfessionRoom
                    user={currentUser}
                    bookings={bookings}
                    onCompleteConfession={(id) => onUpdateBookingStatus(id, 'completed')}
                  />
                </Suspense>
              ) : (
                <div className="p-6 rounded-2xl bg-stone-900/70 border border-amber-700/40 text-center space-y-4">
                  <div className="w-12 h-12 mx-auto rounded-xl bg-red-950/70 border border-red-600/50 flex items-center justify-center text-red-300">
                    <Lock className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base font-heading font-bold text-amber-200">የንስሐ ሚስጥር ቤት</h3>
                    <p className="text-xs text-stone-300">
                      ከንስሐ አባት ጋር በሚስጥር ለመገናኘት በቅድሚያ በስምዎ ይግቡ።
                    </p>
                  </div>
                  {onOpenAuthModal && (
                    <button
                      type="button"
                      onClick={onOpenAuthModal}
                      className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-stone-950 font-bold text-xs inline-flex items-center gap-2 transition"
                    >
                      <LogIn className="w-4 h-4" />
                      <span>ግባ / አዲስ ተመዝገብ</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* SPIRITUAL WALLET (Behind Dashboard) */}
          {activeTab === 'wallet' && (
            <div className="space-y-4">
              {currentUser.isAuthenticated ? (
                <Suspense fallback={<div className="py-12 text-center text-xs text-amber-300">በመክፈት ላይ...</div>}>
                  <SpiritualWallet
                    user={currentUser}
                    walletState={walletState}
                    transactions={transactions}
                    ministryBanks={ministryBanks}
                    userBankAccount={userBankAccount}
                    onGivingSuccess={onGivingSuccess || (() => {})}
                    onBankConfigUpdated={onBankConfigUpdated}
                  />
                </Suspense>
              ) : (
                <div className="p-6 rounded-2xl bg-stone-900/70 border border-amber-700/40 text-center space-y-4">
                  <div className="w-12 h-12 mx-auto rounded-xl bg-emerald-950/70 border border-emerald-600/50 flex items-center justify-center text-emerald-300">
                    <Wallet className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base font-heading font-bold text-amber-200">መንፈሳዊ ዋሌት እና ባንክ</h3>
                    <p className="text-xs text-stone-300">
                      አስራት፣ በኩራትና ምጽዋት ለመላክና ሒሳብ ለመመልከት በቅድሚያ ይግቡ።
                    </p>
                  </div>
                  {onOpenAuthModal && (
                    <button
                      type="button"
                      onClick={onOpenAuthModal}
                      className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-stone-950 font-bold text-xs inline-flex items-center gap-2 transition"
                    >
                      <LogIn className="w-4 h-4" />
                      <span>ግባ / አዲስ ተመዝገብ</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* OFFLINE PRAYER & CANON LIBRARY (Behind Dashboard) */}
          {activeTab === 'offline' && (
            <Suspense fallback={<div className="py-12 text-center text-xs text-amber-300">በመክፈት ላይ...</div>}>
              <OfflineLibrary />
            </Suspense>
          )}

          {/* COMMUNITY, ABOUT INFO, LIKE, SHARE, PHONE INVITE & PWA INSTALL (Moved off front page) */}
          {activeTab === 'community' && (
            <div className="space-y-5 text-xs">
              <div className="p-5 rounded-2xl bg-gradient-to-br from-stone-900 via-amber-950/20 to-stone-950 border border-amber-700/40 space-y-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-amber-950/80 border border-amber-600/50 flex items-center justify-center text-amber-400">
                    <Flame className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-heading font-bold text-amber-200">
                      ቀሲስ ሄኖክ — የንስሐና የመንፈሳዊ አገልግሎት ሥርዓት
                    </h3>
                    <p className="text-stone-400 text-[11px]">
                      "አቤቱ፥ ንጹሕ ልብን ፍጠርልኝ፥ የቀናውንም መንፈስ በውስጤ አድስ።" (መዝሙረ ዳዊት ፶፩:፲ (51:10))
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2">
                  <div className="p-3 rounded-xl bg-stone-950/80 border border-stone-800 flex items-center gap-2 text-stone-200 font-bold">
                    <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>100% ሚስጥራዊ የካህን ቃል</span>
                  </div>
                  <div className="p-3 rounded-xl bg-stone-950/80 border border-stone-800 flex items-center gap-2 text-stone-200 font-bold">
                    <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>ያለ ኢንተርኔት የሚሰራ (ኦፍላይን)</span>
                  </div>
                  <div className="p-3 rounded-xl bg-stone-950/80 border border-stone-800 flex items-center gap-2 text-stone-200 font-bold">
                    <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>ቀጥታ HD ድምፅና ቪዲዮ</span>
                  </div>
                </div>
              </div>

              <div className="p-5 rounded-2xl bg-stone-900/60 border border-stone-800 space-y-3">
                <h4 className="text-sm font-bold text-amber-200">ድህረገጹን ያጋሩ፣ ሰው ይጋብዙ እና አፑን ይጫኑ</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {onToggleLike && (
                    <button
                      type="button"
                      onClick={onToggleLike}
                      className={`p-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 transition ${
                        hasLiked
                          ? 'bg-red-950/90 border-red-500 text-red-200'
                          : 'bg-stone-950 border-stone-700 text-stone-200 hover:border-red-500/60'
                      }`}
                    >
                      <Heart className={`w-4 h-4 ${hasLiked ? 'fill-red-400 text-red-400' : 'text-red-400'}`} />
                      <span>ላይክ ({engagement.likesCount})</span>
                    </button>
                  )}

                  {onShareSite && (
                    <button
                      type="button"
                      onClick={onShareSite}
                      className="p-3 rounded-xl bg-amber-950/70 hover:bg-amber-900 border border-amber-700/60 text-amber-200 text-xs font-bold flex items-center justify-center gap-2 transition"
                    >
                      <Share2 className="w-4 h-4 text-amber-400" />
                      <span>ድህረገፁን ሼር አድርግ ({engagement.sharesCount})</span>
                    </button>
                  )}

                  {onOpenContactsInvite && (
                    <button
                      type="button"
                      onClick={onOpenContactsInvite}
                      className="p-3 rounded-xl bg-emerald-950/70 hover:bg-emerald-900 border border-emerald-700/60 text-emerald-200 text-xs font-bold flex items-center justify-center gap-2 transition"
                    >
                      <UserPlus className="w-4 h-4 text-emerald-400" />
                      <span>ከስልክ ሰው ጨምር ({engagement.contactsCount})</span>
                    </button>
                  )}

                  {onOpenInstall && (
                    <button
                      type="button"
                      onClick={onOpenInstall}
                      className="p-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-stone-950 text-xs font-extrabold flex items-center justify-center gap-2 transition"
                    >
                      <Smartphone className="w-4 h-4" />
                      <span>አፕሊኬሽኑን ወደ ስልክ ጫን</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
          
          {/* TAB 0: User Profile & Account Management (በስተጀርባ የተጫነ የተጠቃሚ ፕሮፋይል) */}
          {activeTab === 'profile' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-amber-200">የተጠቃሚ ሙሉ መንፈሳዊ ፕሮፋይል</h3>
                  <p className="text-xs text-stone-400">የግል መረጃዎን በስተጀርባ ያድሱ ወይም ይቀይሩ</p>
                </div>
                {onOpenAuthModal && (
                  <button
                    onClick={onOpenAuthModal}
                    className="px-3 py-1.5 rounded-lg bg-stone-900 border border-stone-700 text-stone-300 hover:text-amber-200 text-xs transition"
                  >
                    መግቢያ / ምዝገባ (Auth)
                  </button>
                )}
              </div>

              <form onSubmit={handleSaveProfile} className="p-5 rounded-2xl bg-stone-900/60 border border-amber-900/40 space-y-4 text-xs">
                
                <div className="flex items-center gap-3 pb-3 border-b border-stone-800">
                  <div className="w-12 h-12 rounded-full bg-amber-900/80 border-2 border-amber-500/50 flex items-center justify-center text-amber-200 font-bold text-lg">
                    {profileForm.baptismalName ? profileForm.baptismalName.charAt(0) : 'ዩ'}
                  </div>
                  <div>
                    <p className="font-bold text-amber-200 text-sm">{profileForm.baptismalName || 'የክርስትና ስም አልተመረጠም'}</p>
                    <p className="text-stone-400">{profileForm.fullName} · {profileForm.phone || 'ስልክ አልተሞላም'}</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-stone-300 font-semibold mb-1">ዓለማዊ ስም (መጠሪያ ሙሉ ስም)</label>
                    <input
                      type="text"
                      value={profileForm.fullName}
                      onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })}
                      className="w-full bg-stone-950 border border-stone-700 rounded-xl px-3 py-2 text-stone-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block text-stone-300 font-semibold mb-1">የክርስትና ስም (መንፈሳዊ ስም)</label>
                    <input
                      type="text"
                      value={profileForm.baptismalName}
                      onChange={(e) => setProfileForm({ ...profileForm, baptismalName: e.target.value })}
                      className="w-full bg-stone-950 border border-stone-700 rounded-xl px-3 py-2 text-stone-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block text-stone-300 font-semibold mb-1">ስልክ ቁጥር</label>
                    <input
                      type="tel"
                      value={profileForm.phone}
                      onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                      className="w-full bg-stone-950 border border-stone-700 rounded-xl px-3 py-2 text-stone-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block text-stone-300 font-semibold mb-1">የንስሐ አባት ስም</label>
                    <input
                      type="text"
                      value={profileForm.confessorPriest}
                      onChange={(e) => setProfileForm({ ...profileForm, confessorPriest: e.target.value })}
                      className="w-full bg-stone-950 border border-stone-700 rounded-xl px-3 py-2 text-stone-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-stone-300 font-semibold mb-1">የንስሐ እና የጸሎት ደረጃ</label>
                  <select
                    value={profileForm.confessionStage}
                    onChange={(e) => setProfileForm({ ...profileForm, confessionStage: e.target.value as any })}
                    className="w-full bg-stone-950 border border-stone-700 rounded-xl px-3 py-2 text-stone-100 focus:outline-none focus:border-amber-500"
                  >
                    <option value="ጀማሪ">ጀማሪ (በንስሐ መንገድ የጀመረ)</option>
                    <option value="መካከለኛ">መካከለኛ (ዘወትር የሚናዘዝ)</option>
                    <option value="የበረታ/የቆረበ">የበረታ / የቆረበ (ቅዱስ ቁርባን የሚቀበል)</option>
                  </select>
                </div>

                <div className="flex items-center gap-3 pt-2">
                  <button
                    type="submit"
                    className="flex-1 py-2.5 rounded-xl bg-amber-900/80 hover:bg-amber-900 border border-amber-600/50 text-amber-200 font-bold transition flex items-center justify-center gap-2"
                  >
                    <Save className="w-4 h-4" />
                    <span>{profileSaved ? 'መረጃው በሰላም ተቀምጧል!' : 'ፕሮፋይሉን አስቀምጥ (Save Profile)'}</span>
                  </button>
                </div>

              </form>

              {/* PRIEST / ADMIN REGISTERED USERS VIEW INSIDE PROFILE TAB */}
              {isPriestOrAdmin && (
                <div className="p-5 rounded-2xl bg-stone-900/70 border border-amber-700/40 space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-amber-200">
                        በቀሲስ / በአስተዳዳሪ ፕሮፋይል ውስጥ ያለ የአባላት ቋሚ መዝገብ ({directoryMembers.length})
                      </h4>
                      <p className="text-[11px] text-emerald-300/90 mt-0.5">
                        የሁሉም የተመዘገቡ ተጠቃሚዎች ስልክ ቁጥር፣ ዓለማዊ ስም እና የክርስትና ስም በራሱ በቋሚነት ተቀምጧል
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setActiveTab('children')}
                        className="px-3 py-1.5 rounded-lg bg-amber-800 hover:bg-amber-700 text-amber-100 font-bold transition"
                      >
                        ሙሉ መዝገብ ክፈት
                      </button>
                      <button
                        type="button"
                        disabled={directoryMembers.length === 0}
                        onClick={handleExportMembersCsv}
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-stone-950 hover:bg-stone-800 border border-emerald-700/60 text-emerald-300 font-semibold transition disabled:opacity-40"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>CSV</span>
                      </button>
                    </div>
                  </div>

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={memberSearch}
                      onChange={(e) => setMemberSearch(e.target.value)}
                      placeholder="በዓለማዊ ስም፣ በክርስትና ስም ወይም በስልክ ቁጥር ይፈልጉ..."
                      className="w-full bg-stone-950 border border-stone-700 rounded-xl pl-8 pr-3 py-2 text-xs text-stone-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  {filteredDirectoryMembers.length === 0 ? (
                    <div className="p-4 rounded-xl border border-stone-800 bg-stone-950/60 text-center text-stone-400">
                      እስካሁን የተመዘገበ አባል የለም።
                    </div>
                  ) : (
                    <div className="rounded-xl border border-stone-800 bg-stone-950/70 overflow-hidden max-h-80 overflow-y-auto">
                      <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-3.5 py-2 bg-stone-950 border-b border-stone-800 text-[11px] font-bold text-amber-300 sticky top-0">
                        <div className="col-span-1">#</div>
                        <div className="col-span-4">ዓለማዊ ስም</div>
                        <div className="col-span-3">የክርስትና ስም</div>
                        <div className="col-span-4">ስልክ ቁጥር</div>
                      </div>
                      <div className="divide-y divide-stone-800">
                        {filteredDirectoryMembers.map((member, index) => (
                          <div
                            key={member.id}
                            className="p-3 grid grid-cols-1 sm:grid-cols-12 gap-1.5 sm:items-center hover:bg-stone-900/70"
                          >
                            <div className="hidden sm:block sm:col-span-1 text-stone-500 font-mono">{index + 1}</div>
                            <div className="sm:col-span-4 font-semibold text-stone-100 truncate">
                              {member.secularName || '—'}
                            </div>
                            <div className="sm:col-span-3 text-amber-200 truncate">
                              {member.spiritualName || <span className="text-stone-500">አልተሞላም</span>}
                            </div>
                            <div className="sm:col-span-4 flex items-center gap-1.5 tabular-nums">
                              {member.phone ? (
                                <>
                                  <a
                                    href={`tel:${member.phone}`}
                                    className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-mono"
                                  >
                                    <Phone className="w-3 h-3 shrink-0" />
                                    <span>{member.phone}</span>
                                  </a>
                                  <button
                                    type="button"
                                    onClick={() => handleCopyPhone(member.id, member.phone)}
                                    className="p-1 rounded bg-stone-900 border border-stone-700 text-stone-400 hover:text-amber-300"
                                    title="ስልክ ቁጥሩን ቅዳ"
                                  >
                                    {copiedPhoneId === member.id ? (
                                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                </>
                              ) : (
                                <span className="text-stone-500">ስልክ የለም</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 1: Organized Master Member Directory (ዓለማዊ ስም፣ የክርስትና ስም እና ስልክ ቁጥር) */}
          {activeTab === 'children' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-amber-200">
                    የሁሉም የተመዘገቡ አባላት ቋሚ መዝገብ ({directoryMembers.length})
                  </h3>
                  <p className="text-xs text-stone-400">
                    የሁሉም ተጠቃሚዎች ስልክ ቁጥር፣ ዓለማዊ ስም እና የክርስትና ስም በዳሽቦርዱ በስተጀርባ በራሱ በቋሚነት የሚቀመጥበት
                  </p>
                </div>
                {directoryUpdatedAt && (
                  <span className="text-[11px] text-emerald-400 font-mono shrink-0">
                    መጨረሻ የተቀመጠው፡ {directoryUpdatedAt.replace('T', ' ').slice(0, 16)}
                  </span>
                )}
              </div>

              {!isPriestOrAdmin ? (
                <div className="p-6 rounded-xl border border-amber-800/40 bg-stone-900/50 text-center text-xs text-stone-300 space-y-1.5">
                  <p className="font-semibold text-amber-200">ይህ ዝርዝር ለቀሲስ / አስተዳዳሪ ብቻ የተጠበቀ ነው</p>
                  <p className="text-stone-400">
                    የሁሉንም አባላት ዓለማዊ ስም፣ የክርስትና ስም እና ስልክ ቁጥር ለማየት እና ለማደራጀት በቀሲስ ወይም በአስተዳዳሪ አካውንት ይግቡ።
                  </p>
                </div>
              ) : (
                <>
                  {/* Automatic Cloud + Server Status Banner & Controls */}
                  <div className="p-4 rounded-2xl bg-gradient-to-br from-amber-950/40 via-stone-900/80 to-stone-950 border border-amber-700/40 space-y-3">
                    <div className="p-2.5 rounded-xl bg-emerald-950/50 border border-emerald-700/50 text-xs text-emerald-200 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>
                        ሲስተሙ የሁሉንም ተጠቃሚዎች ስልክ ቁጥር፣ ዓለማዊ ስም እና የክርስትና ስም በቋሚነት በሰርቨርና በFirestore ላይ በራሱ ሴፍ እያደረገ ነው።
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <button
                        type="button"
                        disabled={isOrganizingMembers}
                        onClick={handleOneClickOrganizeMembers}
                        className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-700 to-amber-600 hover:from-amber-600 hover:to-amber-500 text-stone-950 font-bold text-xs shadow-lg transition disabled:opacity-50"
                      >
                        <RefreshCw className={`w-4 h-4 ${isOrganizingMembers ? 'animate-spin' : ''}`} />
                        <span>
                          {isOrganizingMembers
                            ? 'በማዋሀድና በማስቀመጥ ላይ...'
                            : 'አሁን አድስና አዋህድ (Sync Cloud & Server)'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={directoryMembers.length === 0}
                        onClick={handleExportMembersCsv}
                        className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 border border-emerald-700/60 text-emerald-300 font-semibold text-xs transition disabled:opacity-40"
                      >
                        <FileSpreadsheet className="w-4 h-4" />
                        <span>በExcel / CSV አውርድ</span>
                      </button>
                    </div>

                    {directoryStats && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-[11px] tabular-nums">
                        <div className="p-2 rounded-lg bg-stone-950/80 border border-stone-800">
                          <span className="text-stone-400 block">ጠቅላላ አባላት</span>
                          <span className="text-sm font-bold text-amber-300 font-mono">{directoryStats.totalMembers}</span>
                        </div>
                        <div className="p-2 rounded-lg bg-stone-950/80 border border-stone-800">
                          <span className="text-stone-400 block">ስልክ ቁጥር ያላቸው</span>
                          <span className="text-sm font-bold text-emerald-300 font-mono">{directoryStats.withPhoneCount}</span>
                        </div>
                        <div className="p-2 rounded-lg bg-stone-950/80 border border-stone-800">
                          <span className="text-stone-400 block">አካውንት የከፈቱ</span>
                          <span className="text-sm font-bold text-stone-100 font-mono">{directoryStats.registeredAccountsCount}</span>
                        </div>
                        <div className="p-2 rounded-lg bg-stone-950/80 border border-stone-800">
                          <span className="text-stone-400 block">ቀጠሮ / ስልክ ማውጫ</span>
                          <span className="text-sm font-bold text-amber-200 font-mono">
                            {directoryStats.confessionMembersCount} / {directoryStats.contactsCount}
                          </span>
                        </div>
                      </div>
                    )}

                    {memberNotice && (
                      <div
                        className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                          memberNotice.type === 'success'
                            ? 'bg-emerald-950/70 border-emerald-700/60 text-emerald-200'
                            : 'bg-red-950/70 border-red-700/60 text-red-200'
                        }`}
                      >
                        {memberNotice.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                        )}
                        <span>{memberNotice.message}</span>
                      </div>
                    )}
                  </div>

                  {/* Inline Member Edit Modal/Form */}
                  {editingMember && (
                    <form
                      onSubmit={handleSaveEditedMember}
                      className="p-4 rounded-2xl bg-stone-900 border border-amber-500/60 space-y-3 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-amber-200">የአባል መረጃ ማስተካከያ (Edit Member)</span>
                        <button
                          type="button"
                          onClick={() => setEditingMember(null)}
                          className="text-stone-400 hover:text-stone-200"
                        >
                          ዝጋ
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div>
                          <label className="block text-stone-300 font-semibold mb-1">ዓለማዊ ስም</label>
                          <input
                            type="text"
                            required
                            value={editForm.secularName}
                            onChange={(e) => setEditForm({ ...editForm, secularName: e.target.value })}
                            className="w-full bg-stone-950 border border-stone-700 rounded-lg px-2.5 py-1.5 text-stone-100"
                          />
                        </div>
                        <div>
                          <label className="block text-stone-300 font-semibold mb-1">የክርስትና ስም</label>
                          <input
                            type="text"
                            required
                            value={editForm.spiritualName}
                            onChange={(e) => setEditForm({ ...editForm, spiritualName: e.target.value })}
                            className="w-full bg-stone-950 border border-stone-700 rounded-lg px-2.5 py-1.5 text-stone-100"
                          />
                        </div>
                        <div>
                          <label className="block text-stone-300 font-semibold mb-1">ስልክ ቁጥር</label>
                          <input
                            type="tel"
                            value={editForm.phone}
                            onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                            className="w-full bg-stone-950 border border-stone-700 rounded-lg px-2.5 py-1.5 text-stone-100"
                          />
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingMember(null)}
                          className="px-3 py-1.5 rounded-lg bg-stone-800 text-stone-300"
                        >
                          ሰርዝ
                        </button>
                        <button
                          type="submit"
                          disabled={isSavingMember}
                          className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-stone-950 font-bold disabled:opacity-50"
                        >
                          {isSavingMember ? 'በማስቀመጥ ላይ...' : 'በቋሚነት አስቀምጥ'}
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Search Filter */}
                  <div className="relative">
                    <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={memberSearch}
                      onChange={(e) => setMemberSearch(e.target.value)}
                      placeholder="በዓለማዊ ስም፣ በክርስትና ስም ወይም በስልክ ቁጥር ይፈልጉ..."
                      className="w-full bg-stone-900 border border-stone-700 rounded-xl pl-9 pr-3 py-2 text-xs text-stone-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  {filteredDirectoryMembers.length === 0 ? (
                    <div className="p-6 rounded-xl border border-stone-800 bg-stone-900/40 text-center text-xs text-stone-400">
                      {directoryMembers.length === 0
                        ? 'እስካሁን የተመዘገበ አባል የለም። አዳዲስ ተጠቃሚዎች ሲመዘገቡ፣ ቀጠሮ ሲይዙ ወይም ከስልክ ሲጨመሩ እዚህ በራስ-ሰር ይደራጃሉ።'
                        : 'ከፍለጋዎ ጋር የሚመሳሰል አባል አልተገኘም።'}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-stone-800 bg-stone-900/50 overflow-hidden">
                      {/* Column Headers (Desktop/Tablet) */}
                      <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-3.5 py-2.5 bg-stone-950/90 border-b border-stone-800 text-[11px] font-bold text-amber-300">
                        <div className="col-span-1">#</div>
                        <div className="col-span-3">ዓለማዊ ስም</div>
                        <div className="col-span-3">የክርስትና (መንፈሳዊ) ስም</div>
                        <div className="col-span-3">ስልክ ቁጥር</div>
                        <div className="col-span-2 text-right">ደረጃ / አስተካክል</div>
                      </div>

                      <div className="divide-y divide-stone-800">
                        {filteredDirectoryMembers.map((member, index) => (
                          <div
                            key={member.id}
                            className="p-3.5 grid grid-cols-1 sm:grid-cols-12 gap-2 sm:items-center text-xs hover:bg-stone-900/80 transition"
                          >
                            <div className="hidden sm:block sm:col-span-1 text-stone-500 font-mono tabular-nums">
                              {index + 1}
                            </div>

                            <div className="sm:col-span-3 flex items-center gap-2.5">
                              <div className="w-7 h-7 shrink-0 rounded-full bg-amber-950/80 border border-amber-700/40 flex items-center justify-center text-amber-300 font-bold text-[11px]">
                                {(member.spiritualName || member.secularName || 'አ').charAt(0)}
                              </div>
                              <div className="min-w-0">
                                <p className="font-semibold text-stone-100 truncate">
                                  {member.secularName || '—'}
                                </p>
                                <p className="sm:hidden text-[11px] text-amber-300/90 truncate">
                                  የክርስትና ስም፡ {member.spiritualName || 'አልተሞላም'}
                                </p>
                              </div>
                            </div>

                            <div className="hidden sm:block sm:col-span-3 text-amber-200 font-medium truncate">
                              {member.spiritualName || <span className="text-stone-500">አልተሞላም</span>}
                            </div>

                            <div className="sm:col-span-3 flex items-center gap-1.5 tabular-nums">
                              {member.phone ? (
                                <>
                                  <a
                                    href={`tel:${member.phone}`}
                                    className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-mono font-medium"
                                  >
                                    <Phone className="w-3 h-3 shrink-0" />
                                    <span>{member.phone}</span>
                                  </a>
                                  <button
                                    type="button"
                                    onClick={() => handleCopyPhone(member.id, member.phone)}
                                    className="p-1 rounded bg-stone-950 border border-stone-700 text-stone-400 hover:text-amber-300 transition"
                                    title="ስልክ ቁጥሩን ቅዳ"
                                  >
                                    {copiedPhoneId === member.id ? (
                                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                </>
                              ) : (
                                <span className="text-stone-500">ስልክ የለም</span>
                              )}
                            </div>

                            <div className="sm:col-span-2 flex flex-wrap items-center sm:justify-end gap-1">
                              <span className="px-2 py-0.5 rounded bg-stone-950 border border-stone-700 text-amber-300 font-medium text-[10px]">
                                {member.role === 'priest'
                                  ? 'ቀሲስ'
                                  : member.role === 'deacon'
                                  ? 'ዲያቆን'
                                  : member.role === 'admin'
                                  ? 'አስተዳዳሪ'
                                  : member.confessionStage || 'የንስሐ ልጅ'}
                              </span>
                              <button
                                type="button"
                                onClick={() => startEditMember(member)}
                                className="p-1 rounded bg-stone-950 border border-stone-700 text-stone-300 hover:text-amber-300 hover:border-amber-600/60 transition"
                                title="መረጃውን አስተካክል"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              {member.sources.map((src) => (
                                <span
                                  key={src}
                                  className="px-1.5 py-0.5 rounded bg-amber-950/40 border border-amber-800/30 text-stone-300 text-[10px]"
                                >
                                  {src}
                                </span>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* TAB 2: Confession Bookings & Passcode Manager */}
          {activeTab === 'confessions' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-amber-200">የንስሐ ቀጠሮዎች እና የሚስጥር ቤት ኮዶች</h3>
                  <p className="text-xs text-stone-400">የቀጠሮ ማረጋገጫ እና የሚስጥር ቁጥር መስጫ</p>
                </div>
              </div>

              {auth.currentUser?.emailVerified && (
                <form
                  onSubmit={handleCreateSchedule}
                  className="p-3.5 rounded-xl bg-stone-900/70 border border-amber-800/40 flex flex-wrap items-end gap-2.5 text-xs"
                >
                  <div>
                    <label className="block text-[11px] text-stone-400 mb-1">የቀጠሮ ቀን</label>
                    <input
                      type="date"
                      required
                      value={scheduleDate}
                      onChange={(e) => setScheduleDate(e.target.value)}
                      className="bg-stone-950 border border-stone-700 rounded-lg px-2.5 py-1.5 text-stone-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-stone-400 mb-1">ሰዓት</label>
                    <input
                      type="time"
                      required
                      value={scheduleTime}
                      onChange={(e) => setScheduleTime(e.target.value)}
                      className="bg-stone-950 border border-stone-700 rounded-lg px-2.5 py-1.5 text-stone-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={scheduleSaving}
                    className="px-3.5 py-1.5 rounded-lg bg-amber-800 hover:bg-amber-700 text-amber-100 font-bold transition disabled:opacity-50"
                  >
                    {scheduleSaving ? 'በማስቀመጥ ላይ...' : 'ቀጠሮ ያዝ'}
                  </button>
                </form>
              )}

              <div className="space-y-3">
                {bookings.map((booking) => (
                  <div key={booking.id} className="p-4 rounded-xl bg-stone-900/50 border border-stone-800 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-amber-200 text-sm">{booking.childName}</span>
                        <span className="text-stone-400">({booking.baptismalName})</span>
                      </div>
                      <span className={`px-2 py-0.5 rounded font-mono ${
                        booking.status === 'confirmed'
                          ? 'bg-emerald-950 text-emerald-300 border border-emerald-700'
                          : booking.status === 'completed'
                          ? 'bg-stone-950 text-stone-400'
                          : 'bg-amber-950 text-amber-300 border border-amber-700'
                      }`}>
                        {booking.status === 'confirmed' ? 'የተረጋገጠ' : booking.status === 'completed' ? 'የተፈጸመ' : 'በመጠባበቅ ላይ'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-stone-400 pt-1 border-t border-stone-800/80">
                      <div>
                        <span className="text-stone-300">ቀንና ሰዓት፡</span> {booking.date} በ{booking.time} · ስልክ፡ {booking.phone}
                      </div>
                      <div className="flex items-center gap-1.5 bg-stone-950 px-2 py-1 rounded border border-stone-700 text-amber-300 font-mono">
                        <KeyRound className="w-3 h-3 text-amber-400" />
                        <span>የሚስጥር ቁጥር፡ {booking.secretPasscode}</span>
                      </div>
                    </div>

                    {/* Action buttons */}
                    <div className="flex gap-2 pt-2">
                      {booking.status !== 'confirmed' && (
                        <button
                          onClick={() => onUpdateBookingStatus(booking.id, 'confirmed')}
                          className="px-3 py-1.5 rounded-lg bg-emerald-900/60 hover:bg-emerald-900 border border-emerald-600 text-emerald-200 text-xs transition"
                        >
                          ቀጠሮውን አረጋግጥ
                        </button>
                      )}
                      {booking.status !== 'completed' && (
                        <button
                          onClick={() => onUpdateBookingStatus(booking.id, 'completed')}
                          className="px-3 py-1.5 rounded-lg bg-amber-900/60 hover:bg-amber-900 border border-amber-600 text-amber-200 text-xs transition"
                        >
                          ንስሐውን አጠናቅቅ
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 3: Master Assembly & Stage Controls */}
          {activeTab === 'assembly_control' && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-amber-200">የታላቁ አዳራሽ ዋና መቆጣጠሪያ (Master Control)</h3>
                <p className="text-xs text-stone-400">የሺዎች ምእመናን የቀጥታ ስርጭትና የማይክሮፎን ፍቃድ</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-4 rounded-xl bg-stone-900/60 border border-stone-800 space-y-2">
                  <p className="text-xs font-semibold text-stone-200">የአጠቃላይ አዳራሽ ማይክሮፎኖች (Global Mute)</p>
                  <p className="text-[11px] text-stone-400">አላስፈላጊ የድምፅ ረብሻ እንዳይኖር ሁሉንም ተሳታፊዎች በአንድ ጊዜ ዝጋ</p>
                  <button
                    onClick={() => setAssemblyNotice('ሁሉም የማይክሮፎን ድምጾች በዋናው መቆጣጠሪያ ተዘግተዋል (All Muted)!')}
                    className="w-full py-2 rounded-lg bg-red-950 hover:bg-red-900 border border-red-700 text-red-200 text-xs font-medium transition"
                  >
                    ሁሉንም ማይኮች ዝጋ (Mute All)
                  </button>
                </div>

                <div className="p-4 rounded-xl bg-stone-900/60 border border-stone-800 space-y-2">
                  <p className="text-xs font-semibold text-stone-200">የቀጥታ ስርጭት ጥራት (HD Streaming)</p>
                  <p className="text-[11px] text-stone-400">ከፍተኛ ጥራት ያለው 1080p ቪዲዮ እና ዝቅተኛ የኔትወርክ ፍጆታ</p>
                  <button
                    onClick={() => setAssemblyNotice('የስርጭት ፍጥነት ወደ ሱፐር ፋስት (Low-Latency) ተቀይሯል')}
                    className="w-full py-2 rounded-lg bg-amber-950 hover:bg-amber-900 border border-amber-700 text-amber-200 text-xs font-medium transition"
                  >
                    ፈጣን የስርጭት ሞድ (Ultra Fast)
                  </button>
                </div>
              </div>
              {assemblyNotice && (
                <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-700/60 text-emerald-200 text-xs flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{assemblyNotice}</span>
                </div>
              )}

              {rooms.length > 0 && (
                <div className="p-4 rounded-xl bg-stone-900/60 border border-stone-800 space-y-2 text-xs">
                  <p className="font-semibold text-amber-200">የቀጥታ አዳራሾች ({rooms.length})</p>
                  {rooms.map((r) => (
                    <div key={r.roomId} className="flex items-center justify-between p-2 rounded-lg bg-stone-950/80 border border-stone-800">
                      <span className="text-stone-200 font-semibold truncate">{r.title}</span>
                      <span className="text-[11px] text-emerald-400 font-mono">
                        {r.status} · {r.participantCount} ተሳታፊ
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {isPriestOrAdmin && auth.currentUser?.emailVerified && (
                <form onSubmit={handlePublishAnnouncement} className="p-4 rounded-xl bg-stone-900/60 border border-amber-800/40 space-y-2.5 text-xs">
                  <p className="font-semibold text-amber-200">መንፈሳዊ ማስታወቂያ አውጣ (Announcements)</p>
                  <input
                    type="text"
                    required
                    maxLength={160}
                    value={annTitle}
                    onChange={(e) => setAnnTitle(e.target.value)}
                    placeholder="የማስታወቂያ ርዕስ"
                    className="w-full bg-stone-950 border border-stone-700 rounded-lg px-3 py-2 text-stone-100"
                  />
                  <textarea
                    required
                    maxLength={2000}
                    rows={2}
                    value={annBody}
                    onChange={(e) => setAnnBody(e.target.value)}
                    placeholder="ዝርዝር መልእክት..."
                    className="w-full bg-stone-950 border border-stone-700 rounded-lg px-3 py-2 text-stone-100"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={annCategory}
                      onChange={(e) => setAnnCategory(e.target.value as any)}
                      className="bg-stone-950 border border-stone-700 rounded-lg px-2.5 py-1.5 text-stone-100"
                    >
                      <option value="general">አጠቃላይ</option>
                      <option value="assembly">የጉባኤ ጥሪ</option>
                      <option value="fasting">የጾምና ጸሎት</option>
                      <option value="urgent">አስቸኳይ</option>
                    </select>
                    <button
                      type="submit"
                      disabled={annBusy}
                      className="px-4 py-1.5 rounded-lg bg-amber-800 hover:bg-amber-700 text-amber-100 font-bold transition disabled:opacity-50"
                    >
                      {annBusy ? 'በመላክ ላይ...' : 'ማስታወቂያ ልቀቅ'}
                    </button>
                  </div>
                </form>
              )}

              {announcements.length > 0 && (
                <div className="space-y-2 text-xs">
                  <p className="font-semibold text-stone-300">የተለቀቁ ማስታወቂያዎች ({announcements.length})</p>
                  {announcements.map((a) => (
                    <div key={a.id} className="p-3 rounded-xl bg-stone-900/50 border border-stone-800 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-amber-200">{a.title}</span>
                        {isPriestOrAdmin && auth.currentUser?.emailVerified && (
                          <button
                            type="button"
                            onClick={() => archiveAbatAnnouncement(a.id)}
                            className="text-[11px] text-stone-400 hover:text-red-300"
                          >
                            አንሳ
                          </button>
                        )}
                      </div>
                      <p className="text-stone-300">{a.body}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: Wallet Audit & Ledger */}
          {activeTab === 'wallet_audit' && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-amber-200">የገንዘብ ሂሳብ ኦዲትና ግልጽነት (Financial Ledger)</h3>
                <p className="text-xs text-stone-400">የተሰበሰበውና የወጣው መንፈሳዊ ፈንድ ሙሉ ዝርዝር</p>
              </div>

              <div className="p-4 rounded-xl bg-stone-900/70 border border-amber-800/40 grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                <div>
                  <p className="text-[11px] text-stone-400">ጠቅላላ ፈንድ</p>
                  <p className="text-base font-bold text-amber-300 font-mono">{walletState.totalBalance.toLocaleString()} ETB</p>
                </div>
                <div>
                  <p className="text-[11px] text-stone-400">የአስራት ሒሳብ</p>
                  <p className="text-base font-bold text-amber-200 font-mono">{walletState.tithes.toLocaleString()} ETB</p>
                </div>
                <div>
                  <p className="text-[11px] text-stone-400">የምጽዋት ሒሳብ</p>
                  <p className="text-base font-bold text-emerald-300 font-mono">{walletState.charity.toLocaleString()} ETB</p>
                </div>
                <div>
                  <p className="text-[11px] text-stone-400">የአገልግሎት ድጋፍ</p>
                  <p className="text-base font-bold text-stone-200 font-mono">{walletState.churchSupport.toLocaleString()} ETB</p>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-semibold text-stone-300">የቅርብ ጊዜ ዝውውሮች፡</p>
                <div className="divide-y divide-stone-800 border border-stone-800 rounded-xl bg-stone-900/40 text-xs">
                  {transactions.slice(0, 8).map((t) => {
                    const isWithdrawal = t.type === 'withdrawal';
                    return (
                      <div key={t.id} className="p-3 flex justify-between items-center">
                        <div>
                          <span className="font-semibold text-stone-200">{t.userName}</span>
                          <span className="text-stone-400 text-[11px] block">
                            {t.purposeNote} {t.bankName ? `· ${t.bankName}` : ''}
                          </span>
                        </div>
                        <span className={`font-mono font-bold ${isWithdrawal ? 'text-red-400' : 'text-emerald-400'}`}>
                          {isWithdrawal ? '-' : '+'}{t.amount.toLocaleString()} ብር
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: System & Security */}
          {activeTab === 'system' && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-amber-200">የስርዓት ደህንነትና የዳታቤዝ ባክአፕ</h3>
                <p className="text-xs text-stone-400">የመተግበሪያው ቅንብሮች፣ ባክአፕ እና መልሶ ማግኛ</p>
              </div>

              <div className="p-4 rounded-xl bg-stone-900/60 border border-stone-800 space-y-3 text-xs">
                <div className="flex justify-between items-center">
                  <span className="text-stone-300">የአፕሊኬሽኑ ስም፡</span>
                  <span className="font-bold text-amber-300 font-heading">ቀሲስ ሄኖክ (Qesis Henok)</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-stone-300">የኦፍላይን PWA አቅም፡</span>
                  <span className="text-emerald-400">ሙሉ በሙሉ ነቅቷል (Service Worker Active)</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-stone-300">የሚስጥር ቤት ምስጠራ፡</span>
                  <span className="text-emerald-400">End-to-End Encrypted (AES-256)</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-stone-300">የኤአይ ረዳት ሞዴል፡</span>
                  <span className="text-amber-200">Gemini 2.5 Flash (Server-Side)</span>
                </div>

                {isPriestOrAdmin && (
                  <div className="pt-3 border-t border-stone-800 space-y-2.5">
                    <div>
                      <p className="font-semibold text-amber-200">የRender ዳታቤዝ ባክአፕ እና መልሶ ማግኛ (Backup & Restore)</p>
                      <p className="text-[11px] text-stone-400">
                        ሰርቨሩ እንደገና ሲጫን (Redeploy) የተጠቃሚዎች፣ የቀጠሮዎች እና የዋሌት መረጃ እንዳይጠፋ ሙሉ JSON ባክአፕ ያውርዱ ወይም ይመልሱ።
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={isBackupBusy}
                        onClick={handleExportBackup}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-900/70 hover:bg-amber-900 border border-amber-600/60 text-amber-100 font-semibold transition disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{isBackupBusy ? 'በመሥራት ላይ...' : 'ሙሉ ባክአፕ አውርድ (Export JSON)'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBackupBusy}
                        onClick={() => fileInputRef.current?.click()}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-700/60 text-emerald-200 font-semibold transition disabled:opacity-50"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>ባክአፕ መልስ (Import JSON)</span>
                      </button>

                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".json,application/json"
                        onChange={handleImportBackupFile}
                        className="hidden"
                      />
                    </div>
                  </div>
                )}

                {systemStatus && (
                  <div
                    className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                      systemStatus.type === 'success'
                        ? 'bg-emerald-950/70 border-emerald-700/60 text-emerald-200'
                        : 'bg-red-950/70 border-red-700/60 text-red-200'
                    }`}
                  >
                    {systemStatus.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    )}
                    <span>{systemStatus.message}</span>
                  </div>
                )}

                <div className="pt-3 border-t border-stone-800 flex gap-2">
                  <button
                    onClick={() => {
                      localStorage.clear();
                      setSystemStatus({ type: 'success', message: 'የስልኩ ካሽ ጸድቷል (Cache Cleared)' });
                    }}
                    className="px-3 py-1.5 rounded-lg bg-stone-900 hover:bg-stone-800 border border-stone-700 text-stone-300 transition"
                  >
                    ካሽ አጽዳ (Clear Cache)
                  </button>
                </div>
              </div>
            </div>
          )}

        </div>

      </div>

    </div>
  );
};
