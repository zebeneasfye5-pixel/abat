import React, { useState, useEffect, Suspense, lazy, useCallback } from 'react';
import { Navbar, FrontViewMode } from './components/Navbar';
import {
  UserProfile,
  ConfessionBooking,
  WalletState,
  WalletTransaction,
  BankAccountInfo,
  MinistryBankAccounts,
  CommunityEngagement,
  AbatAnnouncementRecord,
  AbatRoomRecord,
} from './types';
import type { DashboardTabId } from './components/SuperDashboardDrawer';
import {
  fetchConfessions,
  fetchWalletData,
  fetchCurrentUser,
  getSavedUserSnapshot,
  updateConfessionStatus,
  fetchCommunityEngagement,
  toggleWebsiteLike,
  recordWebsiteShare,
  prewarmMediaConnection,
  syncFirebaseSession,
} from './services/api';
import { prewarmAudioPlayback } from './utils/videoEnhancer';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import {
  auth,
  ensureAbatUserProfile,
  subscribeAbatSchedules,
  subscribeAbatAnnouncements,
  subscribeAbatRooms,
  updateAbatScheduleStatus,
} from './firebase';
import { usePWAInstall } from './hooks/usePWAInstall';
import { Sparkles, WifiOff } from 'lucide-react';

// Front page displays ONLY Zoom Video Meeting (AssemblyHall) and AI Text Generator (SpiritualAIAdvisor)
// All secondary tools & info live cleanly inside SuperDashboardDrawer (3-bar menu)
const AssemblyHall = lazy(() => import('./components/AssemblyHall').then((m) => ({ default: m.AssemblyHall })));
const SpiritualAIAdvisor = lazy(() => import('./components/SpiritualAIAdvisor').then((m) => ({ default: m.SpiritualAIAdvisor })));
const SuperDashboardDrawer = lazy(() => import('./components/SuperDashboardDrawer').then((m) => ({ default: m.SuperDashboardDrawer })));
const AuthProfileModal = lazy(() => import('./components/AuthProfileModal').then((m) => ({ default: m.AuthProfileModal })));
const PWAInstallModal = lazy(() => import('./components/PWAInstallModal').then((m) => ({ default: m.PWAInstallModal })));
const CommunityInviteModal = lazy(() => import('./components/CommunityInviteModal').then((m) => ({ default: m.CommunityInviteModal })));

const EMPTY_GUEST_USER: UserProfile = {
  id: '',
  fullName: '',
  baptismalName: '',
  phone: '',
  email: '',
  role: 'child',
  confessorPriest: 'ቀሲስ ሄኖክ',
  confessionStage: 'ጀማሪ',
  avatarSeed: '',
  isAuthenticated: false,
};

const TabLoader = () => (
  <div className="max-w-4xl mx-auto px-4 py-12 flex flex-col items-center justify-center text-amber-300 space-y-3">
    <div className="w-8 h-8 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
    <p className="text-xs text-slate-400">በመክፈት ላይ...</p>
  </div>
);

export default function App() {
  const [frontView, setFrontView] = useState<FrontViewMode>('both');
  const [liveCount, setLiveCount] = useState<number>(1);
  const [isDashboardOpen, setIsDashboardOpen] = useState(false);
  const [dashboardInitialTab, setDashboardInitialTab] = useState<DashboardTabId>('secret_room');
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [engagement, setEngagement] = useState<CommunityEngagement>({
    likesCount: 0,
    sharesCount: 0,
    contactsCount: 0,
  });
  const [hasLiked, setHasLiked] = useState<boolean>(() => {
    try {
      return localStorage.getItem('qh_site_liked_v1') === '1';
    } catch {
      return false;
    }
  });
  const [shareToast, setShareToast] = useState<string>('');

  // Immediately hydrate saved authenticated user synchronously
  const [user, setUser] = useState<UserProfile>(() => getSavedUserSnapshot() || EMPTY_GUEST_USER);

  // Dashboard-managed bookings, announcements, rooms & wallet
  const [bookings, setBookings] = useState<ConfessionBooking[]>([]);
  const [announcements, setAnnouncements] = useState<AbatAnnouncementRecord[]>([]);
  const [rooms, setRooms] = useState<AbatRoomRecord[]>([]);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [firestoreError, setFirestoreError] = useState<Error | null>(null);

  const [walletState, setWalletState] = useState<WalletState>({
    totalBalance: 0,
    tithes: 0,
    charity: 0,
    churchSupport: 0,
    withdrawnTotal: 0,
  });
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [ministryBanks, setMinistryBanks] = useState<MinistryBankAccounts | undefined>(undefined);
  const [userBankAccount, setUserBankAccount] = useState<BankAccountInfo | null>(null);

  if (firestoreError) {
    throw firestoreError;
  }

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const unsubAuth = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (fbUser && fbUser.emailVerified) {
        try {
          const profile = await ensureAbatUserProfile(fbUser);
          let resolvedUser = profile;
          try {
            const idToken = await fbUser.getIdToken();
            const synced = await syncFirebaseSession(idToken, profile);
            if (synced?.user) {
              const su = synced.user;
              resolvedUser = {
                ...profile,
                ...su,
                fullName:
                  (profile.fullName && profile.fullName !== 'የንስሐ ልጅ' ? profile.fullName : '') ||
                  su.fullName ||
                  profile.fullName,
                baptismalName:
                  (profile.baptismalName && profile.baptismalName !== profile.fullName ? profile.baptismalName : '') ||
                  (su.baptismalName && su.baptismalName !== su.fullName ? su.baptismalName : '') ||
                  profile.baptismalName ||
                  su.baptismalName,
                phone: profile.phone?.trim() || su.phone?.trim() || '',
                role:
                  profile.role === 'admin' || su.role === 'admin'
                    ? 'admin'
                    : profile.role === 'priest' || su.role === 'priest'
                    ? 'priest'
                    : profile.role || su.role,
                isAuthenticated: true,
              };
            }
          } catch {}
          setUser(resolvedUser);
        } catch (err: any) {
          console.warn('Firebase profile sync notice:', err?.message || err);
        }
      }
    });

    fetchCurrentUser()
      .then((loggedInUser) => {
        if (loggedInUser) {
          setUser((prev) => (prev.isAuthenticated ? prev : loggedInUser));
        } else if (!auth.currentUser) {
          const params = new URLSearchParams(window.location.search);
          if (params.get('inviteName') || params.get('invitePhone')) {
            setIsAuthModalOpen(true);
          }
        }
      })
      .catch(() => {});

    fetchCommunityEngagement().then(setEngagement).catch(() => {});

    // Prewarm WebRTC ICE/TURN config immediately since Zoom Assembly is on the front page
    prewarmMediaConnection();

    return () => {
      unsubAuth();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!firebaseUser || !firebaseUser.emailVerified) {
      setAnnouncements([]);
      setRooms([]);
      return;
    }

    const unsubSchedules = subscribeAbatSchedules(
      (fsBookings) => {
        setBookings((prev) => {
          const fsIds = new Set(fsBookings.map((b) => b.id));
          const apiOnly = prev.filter((b) => !fsIds.has(b.id) && !b.id.startsWith('sch_'));
          return [...fsBookings, ...apiOnly];
        });
      },
      (err) => setFirestoreError(err)
    );

    const unsubAnnouncements = subscribeAbatAnnouncements(
      (list) => setAnnouncements(list),
      (err) => setFirestoreError(err)
    );

    const unsubRooms = subscribeAbatRooms(
      (list) => setRooms(list),
      (err) => setFirestoreError(err)
    );

    return () => {
      unsubSchedules();
      unsubAnnouncements();
      unsubRooms();
    };
  }, [firebaseUser]);

  const refreshProtectedData = useCallback(() => {
    if (!user.isAuthenticated) return;
    fetchConfessions().then((apiBookings) => {
      if (!apiBookings || apiBookings.length === 0) return;
      setBookings((prev) => {
        const existingIds = new Set(prev.map((b) => b.id));
        const merged = [...prev];
        for (const b of apiBookings) {
          if (!existingIds.has(b.id)) merged.push(b);
        }
        return merged;
      });
    });
    fetchWalletData().then((data) => {
      if (data.balance) setWalletState(data.balance);
      if (data.transactions) setTransactions(data.transactions);
      if (data.ministryBanks) setMinistryBanks(data.ministryBanks);
      if (data.userBankAccount !== undefined) setUserBankAccount(data.userBankAccount);
    });
  }, [user.isAuthenticated]);

  useEffect(() => {
    refreshProtectedData();
  }, [refreshProtectedData]);

  // Hardware/Browser Back button support for overlays & front view mode
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      if (isDashboardOpen) {
        setIsDashboardOpen(false);
        return;
      }
      if (isAuthModalOpen) {
        setIsAuthModalOpen(false);
        return;
      }
      if (isInviteModalOpen) {
        setIsInviteModalOpen(false);
        return;
      }
      if (isInstallModalOpen) {
        setIsInstallModalOpen(false);
        return;
      }
      const mode = event.state?.frontView as FrontViewMode | undefined;
      if (mode === 'both' || mode === 'assembly' || mode === 'ai-advisor') {
        setFrontView(mode);
      } else {
        setFrontView('both');
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isDashboardOpen, isAuthModalOpen, isInstallModalOpen, isInviteModalOpen]);

  const handleFrontViewChange = useCallback((mode: FrontViewMode) => {
    if (mode === 'assembly' || mode === 'both') {
      prewarmAudioPlayback();
      prewarmMediaConnection();
    }
    setFrontView(mode);
    try {
      window.history.pushState({ frontView: mode }, '');
    } catch {}
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleOpenDashboard = () => {
    try {
      window.history.pushState({ frontView, modal: 'dashboard' }, '');
    } catch {}
    setDashboardInitialTab('secret_room');
    setIsDashboardOpen(true);
  };

  const handleUpdateBookingStatus = async (id: string, status: 'confirmed' | 'completed' | 'cancelled') => {
    setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, status } : b)));
    try {
      await Promise.allSettled([
        updateConfessionStatus(id, status),
        updateAbatScheduleStatus(id, status),
      ]);
    } catch {}
  };

  const handleGivingSuccess = (newTx: WalletTransaction, newBal: WalletState) => {
    setTransactions((prev) => [newTx, ...prev]);
    setWalletState(newBal);
  };

  const handleBankConfigUpdated = (mBanks: MinistryBankAccounts, uBank: BankAccountInfo | null) => {
    setMinistryBanks(mBanks);
    setUserBankAccount(uBank);
  };

  const { isInstallable, install } = usePWAInstall();

  const handleQuickInstall = async () => {
    if (isInstallable) {
      const outcome = await install();
      if (outcome === 'accepted') return;
    }
    setIsInstallModalOpen(true);
  };

  const handleToggleLike = async () => {
    const nextLiked = !hasLiked;
    setHasLiked(nextLiked);
    setEngagement((prev) => ({
      ...prev,
      likesCount: Math.max(0, prev.likesCount + (nextLiked ? 1 : -1)),
    }));
    try {
      localStorage.setItem('qh_site_liked_v1', nextLiked ? '1' : '0');
    } catch {}
    const updated = await toggleWebsiteLike(nextLiked ? 'like' : 'unlike');
    setEngagement(updated);
  };

  const handleShareSite = async () => {
    const url = window.location.origin;
    const text = 'በ"ቀሲስ ሄኖክ" የኢትዮጵያ ኦርቶዶክስ ተዋሕዶ የቀጥታ ዙም ጉባኤና የኤአይ የጽሑፍ አመንጪ ይቀላቀሉ፦';
    try {
      if (navigator.share) {
        await navigator.share({
          title: 'ቀሲስ ሄኖክ — የቀጥታ ጉባኤና ኤአይ',
          text,
          url,
        });
      } else {
        await navigator.clipboard.writeText(`${text}\n${url}`);
        setShareToast('የድህረገጹ ሊንክ ተቀድቷል! ለወዳጆችዎ ይላኩ።');
        setTimeout(() => setShareToast(''), 3500);
      }
      const updated = await recordWebsiteShare();
      setEngagement(updated);
    } catch {}
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#070A10] text-slate-100 selection:bg-amber-500/30 selection:text-amber-200">
      {!isOnline && (
        <div className="bg-amber-500 text-stone-950 text-xs py-2 px-4 text-center font-bold flex items-center justify-center gap-2">
          <WifiOff className="w-4 h-4" />
          <span>የኢንተርኔት ግንኙነት የለም — የኦፍላይን መጻሕፍት በዳሽቦርዱ (3 ሰረዞች) ውስጥ ይገኛሉ።</span>
        </div>
      )}

      <Navbar
        frontView={frontView}
        setFrontView={handleFrontViewChange}
        user={user}
        liveCount={liveCount}
        onOpenAuth={() => setIsAuthModalOpen(true)}
        onOpenDashboard={handleOpenDashboard}
        isOnline={isOnline}
      />

      {shareToast && (
        <div className="fixed bottom-6 right-4 z-50 px-4 py-2.5 rounded-xl bg-emerald-950 border border-emerald-500 text-emerald-200 text-xs font-bold shadow-2xl">
          {shareToast}
        </div>
      )}

      {/* Front Page: ONLY Zoom Video Meeting & AI Text Generator */}
      <main className="flex-1 pb-10">
        <Suspense fallback={<TabLoader />}>
          {/* Keep AssemblyHall mounted even when AI-only is selected so live calls never drop */}
          <div className={frontView === 'ai-advisor' ? 'hidden' : 'block'}>
            <AssemblyHall user={user} onLiveCountChange={setLiveCount} />
          </div>

          <div className={frontView === 'assembly' ? 'hidden' : 'block'}>
            {frontView === 'both' && (
              <div className="max-w-5xl mx-auto px-3 sm:px-5 pt-4">
                <div className="flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-[#0D111A] border border-amber-500/35">
                  <Sparkles className="w-5 h-5 text-amber-400 shrink-0" />
                  <h2 className="text-base sm:text-lg font-heading font-extrabold text-amber-400">
                    የኤአይ መንፈሳዊ የጽሑፍ አመንጪ እና ጥያቄና መልስ
                  </h2>
                </div>
              </div>
            )}
            <SpiritualAIAdvisor user={user} />
          </div>
        </Suspense>
      </main>

      {/* Everything else cleanly organized behind the 3-bar Super Dashboard Drawer */}
      <Suspense fallback={null}>
        {isDashboardOpen && (
          <SuperDashboardDrawer
            isOpen={isDashboardOpen}
            onClose={() => setIsDashboardOpen(false)}
            bookings={bookings}
            onUpdateBookingStatus={handleUpdateBookingStatus}
            walletState={walletState}
            transactions={transactions}
            ministryBanks={ministryBanks}
            userBankAccount={userBankAccount}
            onGivingSuccess={handleGivingSuccess}
            onBankConfigUpdated={handleBankConfigUpdated}
            currentUser={user}
            onUpdateUser={setUser}
            onOpenAuthModal={() => setIsAuthModalOpen(true)}
            onDataRestored={refreshProtectedData}
            announcements={announcements}
            rooms={rooms}
            engagement={engagement}
            hasLiked={hasLiked}
            onToggleLike={handleToggleLike}
            onShareSite={handleShareSite}
            onOpenContactsInvite={() => setIsInviteModalOpen(true)}
            onOpenInstall={handleQuickInstall}
            initialTab={dashboardInitialTab}
          />
        )}

        {isAuthModalOpen && (
          <AuthProfileModal
            isOpen={isAuthModalOpen}
            onClose={() => setIsAuthModalOpen(false)}
            currentUser={user}
            onUpdateUser={setUser}
            onOpenMembersRegistry={() => {
              setIsAuthModalOpen(false);
              setDashboardInitialTab('children');
              setIsDashboardOpen(true);
            }}
          />
        )}

        {isInstallModalOpen && (
          <PWAInstallModal
            isOpen={isInstallModalOpen}
            onClose={() => setIsInstallModalOpen(false)}
          />
        )}

        {isInviteModalOpen && (
          <CommunityInviteModal
            isOpen={isInviteModalOpen}
            onClose={() => setIsInviteModalOpen(false)}
            user={user}
            engagement={engagement}
            onEngagementChange={setEngagement}
            onShareSite={handleShareSite}
          />
        )}
      </Suspense>
    </div>
  );
}
