import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  LogIn,
  LogOut,
  Flame,
  Shield,
  AlertCircle,
  CheckCircle2,
  Smartphone,
  ArrowLeft,
  RefreshCw,
  Users,
  Search,
  Phone,
  Copy,
  ExternalLink,
} from 'lucide-react';
import { MemberDirectoryRecord, UserProfile, UserRole } from '../types';
import {
  registerUser,
  loginUser,
  updateUserProfile,
  logoutUser,
  getAuthToken,
  sendRegistrationOtp,
  verifyRegistrationOtp,
  syncFirebaseSession,
  fetchMembersDirectory,
  mergeMemberDirectories,
} from '../services/api';
import {
  auth,
  signInWithGooglePopup,
  signOutFirebase,
  updateAbatUserProfile,
  isFirebaseBootstrappedAdmin,
  fetchAllAbatUsersForAdmin,
  fetchMemberRegistryFromFirestore,
} from '../firebase';

interface AuthProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  onUpdateUser: (updatedUser: UserProfile) => void;
  onOpenMembersRegistry?: () => void;
}

export const AuthProfileModal: React.FC<AuthProfileModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  onUpdateUser,
  onOpenMembersRegistry,
}) => {
  const [mode, setMode] = useState<'profile' | 'signin' | 'signup'>(
    currentUser.isAuthenticated ? 'profile' : 'signin'
  );
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [profileIncompletePrompt, setProfileIncompletePrompt] = useState(false);

  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // 2-step SMS OTP registration state
  const [signupStep, setSignupStep] = useState<1 | 2>(1);
  const [otpCode, setOtpCode] = useState('');
  const [devOtpNotice, setDevOtpNotice] = useState('');
  const [resendCountdown, setResendCountdown] = useState(0);

  // Priest / Admin inline registered member list
  const [registryMembers, setRegistryMembers] = useState<MemberDirectoryRecord[]>([]);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registrySearch, setRegistrySearch] = useState('');
  const [copiedPhoneId, setCopiedPhoneId] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    fullName: currentUser.fullName || '',
    baptismalName: currentUser.baptismalName || '',
    phone: currentUser.phone || '',
    email: currentUser.email || '',
    password: '',
    confessorPriest: currentUser.confessorPriest || 'ቀሲስ ሄኖክ',
    confessionStage: currentUser.confessionStage || 'ጀማሪ',
    role: (currentUser.role || 'child') as UserRole,
    priestCode: '',
  });

  const isPriestOrAdmin =
    (currentUser.isAuthenticated && (currentUser.role === 'priest' || currentUser.role === 'admin')) ||
    isFirebaseBootstrappedAdmin(auth.currentUser);

  const loadInlineRegistry = useCallback(async () => {
    if (!isPriestOrAdmin) return;
    setRegistryLoading(true);
    try {
      const [serverPayload, fbUsers, cloudRegistry] = await Promise.all([
        fetchMembersDirectory().catch(() => null),
        fetchAllAbatUsersForAdmin().catch(() => [] as UserProfile[]),
        fetchMemberRegistryFromFirestore().catch(() => [] as MemberDirectoryRecord[]),
      ]);
      const { members } = mergeMemberDirectories(serverPayload?.members || [], fbUsers, cloudRegistry);
      setRegistryMembers(members);
    } finally {
      setRegistryLoading(false);
    }
  }, [isPriestOrAdmin]);

  useEffect(() => {
    if (resendCountdown <= 0) return;
    const timer = window.setTimeout(() => {
      setResendCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [resendCountdown]);

  useEffect(() => {
    if (isOpen) {
      setErrorMsg('');
      setSuccessMsg('');
      setProfileIncompletePrompt(false);
      setSignupStep(1);
      setOtpCode('');
      setDevOtpNotice('');
      setResendCountdown(0);
      setRegistrySearch('');
      const params = new URLSearchParams(window.location.search);
      const inviteName = params.get('inviteName')?.trim() || '';
      const invitePhone = params.get('invitePhone')?.trim() || '';

      if (!currentUser.isAuthenticated && (inviteName || invitePhone)) {
        setMode('signup');
        setFormData((prev) => ({
          ...prev,
          fullName: inviteName || prev.fullName,
          baptismalName: inviteName || prev.baptismalName,
          phone: invitePhone || prev.phone,
        }));
        return;
      }

      setMode(currentUser.isAuthenticated ? 'profile' : 'signin');
      if (currentUser.isAuthenticated) {
        setFormData((prev) => ({
          ...prev,
          fullName: currentUser.fullName || '',
          baptismalName: currentUser.baptismalName || '',
          phone: currentUser.phone || '',
          email: currentUser.email || '',
          confessorPriest: currentUser.confessorPriest || 'ቀሲስ ሄኖክ',
          confessionStage: currentUser.confessionStage || 'ጀማሪ',
          role: currentUser.role || 'child',
        }));
        if (isPriestOrAdmin) {
          loadInlineRegistry();
        }
      }
    }
  }, [isOpen, currentUser, isPriestOrAdmin, loadInlineRegistry]);

  if (!isOpen) return null;

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setLoading(true);
    try {
      const { user } = await loginUser(loginIdentifier, loginPassword);
      onUpdateUser(user);
      setMode('profile');
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'መግባት አልተቻለም። ስልክ ቁጥርዎንና የይለፍ ቃልዎን ያረጋግጡ።');
    } finally {
      setLoading(false);
    }
  };

  const handleRequestOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    if (!formData.fullName.trim() || !formData.baptismalName.trim() || !formData.phone.trim() || formData.password.length < 4) {
      setErrorMsg('እባክዎ ዓለማዊ ስም፣ የክርስትና ስም፣ ስልክ ቁጥር እና ቢያንስ 4 ፊደል/ቁጥር የይለፍ ቃል ያስገቡ።');
      return;
    }
    setLoading(true);
    try {
      const otpRes = await sendRegistrationOtp(formData.phone);
      setDevOtpNotice(otpRes.devOtp || '');
      setOtpCode('');
      setSignupStep(2);
      setResendCountdown(60);
      setSuccessMsg(
        otpRes.delivery === 'dev'
          ? 'ባለ 6-አሃዝ የሙከራ ማረጋገጫ ኮድ ተዘጋጅቷል።'
          : `ባለ 6-አሃዝ የማረጋገጫ ኮድ ወደ ${formData.phone} ተልኳል።`
      );
    } catch (err: any) {
      setErrorMsg(err.message || 'የማረጋገጫ ኮድ መላክ አልተቻለም።');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyAndSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const cleanCode = otpCode.replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setErrorMsg('እባክዎ ባለ 6-አሃዝ የማረጋገጫ ኮድ ያስገቡ።');
      return;
    }
    setLoading(true);
    try {
      const { otpToken } = await verifyRegistrationOtp(formData.phone, cleanCode);
      const { user } = await registerUser({
        fullName: formData.fullName,
        baptismalName: formData.baptismalName,
        phone: formData.phone,
        email: '',
        password: formData.password,
        role: formData.role === 'priest' ? 'priest' : formData.role === 'deacon' ? 'deacon' : 'child',
        confessorPriest: formData.confessorPriest,
        confessionStage: formData.confessionStage,
        priestCode: formData.priestCode,
        otpToken,
      });
      onUpdateUser(user);
      setMode('profile');
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'ምዝገባው አልተሳካም።');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    setProfileIncompletePrompt(false);
    setLoading(true);
    try {
      const profile = await signInWithGooglePopup();
      let resolvedUser: UserProfile = profile;
      if (auth.currentUser) {
        try {
          const idToken = await auth.currentUser.getIdToken();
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
      }

      onUpdateUser(resolvedUser);
      setFormData((prev) => ({
        ...prev,
        fullName: resolvedUser.fullName || '',
        baptismalName: resolvedUser.baptismalName || '',
        phone: resolvedUser.phone || '',
        email: resolvedUser.email || '',
        confessorPriest: resolvedUser.confessorPriest || 'ቀሲስ ሄኖክ',
        confessionStage: resolvedUser.confessionStage || 'ጀማሪ',
        role: resolvedUser.role || 'child',
      }));

      const needsDetails =
        !resolvedUser.phone?.trim() ||
        !resolvedUser.baptismalName?.trim() ||
        resolvedUser.baptismalName.trim() === resolvedUser.fullName.trim();

      if (needsDetails) {
        setMode('profile');
        setProfileIncompletePrompt(true);
      } else {
        setMode('profile');
        onClose();
      }
    } catch (err: any) {
      if (err?.code === 'auth/popup-closed-by-user') {
        setErrorMsg('የGoogle መግቢያ መስኮቱ ተዘግቷል። እባክዎ ደግመው ይሞክሩ።');
      } else {
        setErrorMsg(err?.message || 'በGoogle አካውንት መግባት አልተቻለም።');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    await Promise.allSettled([logoutUser(), signOutFirebase()]);
    onUpdateUser({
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
    });
    setLoginIdentifier('');
    setLoginPassword('');
    setProfileIncompletePrompt(false);
    setMode('signin');
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    if (!formData.fullName.trim() || !formData.baptismalName.trim() || !formData.phone.trim()) {
      setErrorMsg('እባክዎ ዓለማዊ ስም፣ የክርስትና ስም እና ስልክ ቁጥር በሙሉ ያስገቡ።');
      return;
    }
    setLoading(true);
    try {
      let updated: UserProfile | null = null;
      if (auth.currentUser) {
        updated = await updateAbatUserProfile(auth.currentUser, {
          fullName: formData.fullName.trim(),
          baptismalName: formData.baptismalName.trim(),
          phone: formData.phone.trim(),
          confessorPriest: formData.confessorPriest,
          confessionStage: formData.confessionStage as any,
        });
      }
      if (getAuthToken()) {
        const apiUpdated = await updateUserProfile({
          fullName: formData.fullName.trim(),
          baptismalName: formData.baptismalName.trim(),
          phone: formData.phone.trim(),
          email: formData.email,
          confessorPriest: formData.confessorPriest,
          confessionStage: formData.confessionStage as any,
        });
        if (!updated) updated = apiUpdated;
      } else if (auth.currentUser) {
        try {
          const idToken = await auth.currentUser.getIdToken();
          const synced = await syncFirebaseSession(idToken, {
            fullName: formData.fullName.trim(),
            baptismalName: formData.baptismalName.trim(),
            phone: formData.phone.trim(),
            confessorPriest: formData.confessorPriest,
            confessionStage: formData.confessionStage as any,
          });
          if (!updated && synced?.user) updated = synced.user;
        } catch {}
      }
      if (!updated) {
        throw new Error('መረጃውን ለማደስ መግባት ያስፈልጋል።');
      }
      onUpdateUser(updated);
      setProfileIncompletePrompt(false);
      setSuccessMsg('ዓለማዊ ስም፣ የክርስትና ስም እና ስልክ ቁጥርዎ በቋሚነት ተቀምጧል!');
      if (isPriestOrAdmin) {
        loadInlineRegistry();
      } else {
        setTimeout(() => {
          setSuccessMsg('');
          onClose();
        }, 1200);
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'መረጃውን ማደስ አልተቻለም።');
    } finally {
      setLoading(false);
    }
  };

  const handleCopyPhone = (id: string, phone: string) => {
    if (!phone) return;
    navigator.clipboard?.writeText(phone).catch(() => {});
    setCopiedPhoneId(id);
    setTimeout(() => setCopiedPhoneId(null), 1500);
  };

  const filteredRegistry = registryMembers.filter((m) => {
    const q = registrySearch.trim().toLowerCase();
    if (!q) return true;
    return (
      m.secularName.toLowerCase().includes(q) ||
      m.spiritualName.toLowerCase().includes(q) ||
      m.phone.toLowerCase().includes(q)
    );
  });

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 overflow-y-auto bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        className={`w-full ${
          mode === 'profile' && isPriestOrAdmin ? 'max-w-2xl' : 'max-w-lg'
        } max-h-[92vh] overflow-y-auto rounded-3xl bg-stone-950 border-2 border-amber-700/50 shadow-2xl p-6 sm:p-8 space-y-5 animate-scale-up relative`}
      >
        
        <button
          onClick={onClose}
          className="absolute top-5 right-5 p-2 rounded-lg bg-stone-900 text-stone-400 hover:text-stone-100 transition"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 pr-10">
          <div className="w-11 h-11 shrink-0 rounded-2xl bg-amber-950/80 border border-amber-500/50 flex items-center justify-center text-amber-300 font-bold">
            <Flame className="w-5 h-5 animate-candle text-amber-400" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-heading font-bold text-amber-100 leading-snug">
              {mode === 'profile'
                ? isPriestOrAdmin
                  ? 'የቀሲስ / የአስተዳዳሪ ፕሮፋይል እና የተመዘገቡ አባላት'
                  : 'የተጠቃሚ መንፈሳዊ ፕሮፋይል'
                : mode === 'signin'
                ? 'ወደ አካውንትዎ ይግቡ'
                : 'አዲስ አካውንት ይፍጠሩ'}
            </h2>
            <p className="text-xs text-stone-400 truncate">ቀሲስ ሄኖክ - የንስሐና የጉባኤ አገልግሎት</p>
          </div>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-950/70 border border-red-700/70 text-xs text-red-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3 rounded-xl bg-emerald-950/70 border border-emerald-700/70 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {profileIncompletePrompt && mode === 'profile' && (
          <div className="p-3.5 rounded-xl bg-amber-950/60 border border-amber-500/60 text-xs text-amber-100 leading-relaxed">
            እንኳን በደህና መጡ! ምዝገባዎ በቋሚነት እንዲቀመጥ እባክዎ <strong>ዓለማዊ ስም</strong>፣ <strong>የክርስትና ስም</strong> እና <strong>ስልክ ቁጥር</strong> ከታች አስተካክለው «መረጃውን አድስ (Save)» ይጫኑ።
          </div>
        )}

        {/* PROFILE VIEW */}
        {mode === 'profile' && (
          <div className="space-y-5">
            <form onSubmit={handleSaveProfile} className="space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-stone-900/60 border border-stone-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-12 h-12 shrink-0 rounded-full bg-amber-900/60 border border-amber-500/40 flex items-center justify-center text-amber-200 font-bold text-base">
                    {(currentUser.baptismalName || currentUser.fullName || 'ተ').charAt(0)}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-amber-200 truncate">{currentUser.baptismalName}</p>
                    <p className="text-stone-400 truncate">
                      {currentUser.fullName} · {currentUser.phone || 'ስልክ አልተሞላም'}
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 shrink-0 rounded-md bg-emerald-950 border border-emerald-700 text-emerald-300 font-medium">
                  {currentUser.role === 'admin'
                    ? 'አስተዳዳሪ (Admin)'
                    : currentUser.role === 'priest'
                    ? 'የንስሐ አባት'
                    : currentUser.role === 'deacon'
                    ? 'ዲያቆን'
                    : 'የንስሐ ልጅ'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-stone-300 font-semibold mb-1">ዓለማዊ ስም (መጠሪያ ሙሉ ስም) *</label>
                  <input
                    type="text"
                    required
                    value={formData.fullName}
                    onChange={(e) => setFormData({ ...formData, fullName: e.target.value })}
                    className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
                  />
                </div>

                <div>
                  <label className="block text-stone-300 font-semibold mb-1">የክርስትና ስም (መንፈሳዊ ስም) *</label>
                  <input
                    type="text"
                    required
                    value={formData.baptismalName}
                    onChange={(e) => setFormData({ ...formData, baptismalName: e.target.value })}
                    placeholder="ለምሳሌ፡ ወልደ ዮሐንስ"
                    className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
                  />
                </div>

                <div>
                  <label className="block text-stone-300 font-semibold mb-1">ስልክ ቁጥር *</label>
                  <input
                    type="tel"
                    required
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    placeholder="09... ወይም +2519..."
                    className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
                  />
                </div>

                <div>
                  <label className="block text-stone-300 font-semibold mb-1">የንስሐ አባት ስም</label>
                  <input
                    type="text"
                    value={formData.confessorPriest}
                    onChange={(e) => setFormData({ ...formData, confessorPriest: e.target.value })}
                    className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-stone-300 font-semibold mb-1">የንስሐ ደረጃ</label>
                <select
                  value={formData.confessionStage}
                  onChange={(e) => setFormData({ ...formData, confessionStage: e.target.value as any })}
                  className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
                >
                  <option value="ጀማሪ">ጀማሪ (በንስሐ መንገድ የጀመረ)</option>
                  <option value="መካከለኛ">መካከለኛ (ዘወትር የሚናዘዝ)</option>
                  <option value="የበረታ/የቆረበ">የበረታ / የቆረበ (ቅዱስ ቁርባን የሚቀበል)</option>
                </select>
              </div>

              <div className="flex gap-2.5 pt-2">
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-2.5 rounded-xl bg-amber-900/80 hover:bg-amber-900 border border-amber-600/50 text-amber-200 font-bold transition disabled:opacity-50"
                >
                  {loading ? 'በማስቀመጥ ላይ...' : 'መረጃውን አድስ (Save)'}
                </button>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-stone-900 hover:bg-red-950 border border-stone-700 hover:border-red-800 text-stone-300 hover:text-red-300 transition"
                >
                  <LogOut className="w-4 h-4" />
                  <span>ሳይን አውት</span>
                </button>
              </div>
            </form>

            {/* PRIEST / ADMIN REGISTERED MEMBERS LIST DIRECTLY IN PROFILE */}
            {isPriestOrAdmin && (
              <div className="pt-4 border-t border-amber-800/40 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-amber-400 shrink-0" />
                    <h3 className="font-bold text-amber-200">
                      የተመዘገቡ አባላት ቋሚ መዝገብ ({registryMembers.length})
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={loadInlineRegistry}
                      disabled={registryLoading}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-900 hover:bg-stone-800 border border-stone-700 text-stone-300 transition disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${registryLoading ? 'animate-spin' : ''}`} />
                      <span>አድስ</span>
                    </button>
                    {onOpenMembersRegistry && (
                      <button
                        type="button"
                        onClick={onOpenMembersRegistry}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-900/70 hover:bg-amber-800 border border-amber-600/50 text-amber-100 font-semibold transition"
                      >
                        <span>ሙሉ ዳሽቦርድ ክፈት</span>
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={registrySearch}
                    onChange={(e) => setRegistrySearch(e.target.value)}
                    placeholder="በስልክ ቁጥር፣ በዓለማዊ ስም ወይም በክርስትና ስም ይፈልጉ..."
                    className="w-full bg-stone-900 border border-stone-700 rounded-xl pl-8 pr-3 py-1.5 text-stone-100 focus:outline-none focus:border-amber-500"
                  />
                </div>

                <div className="rounded-xl border border-stone-800 bg-stone-900/60 overflow-hidden max-h-60 overflow-y-auto">
                  {registryLoading && registryMembers.length === 0 ? (
                    <div className="p-4 text-center text-stone-400">በመጫን ላይ...</div>
                  ) : filteredRegistry.length === 0 ? (
                    <div className="p-4 text-center text-stone-400">እስካሁን የተመዘገበ አባል አልተገኘም።</div>
                  ) : (
                    <div className="divide-y divide-stone-800">
                      <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-3 py-2 bg-stone-950 text-[11px] font-bold text-amber-300 sticky top-0">
                        <div className="col-span-4">ዓለማዊ ስም</div>
                        <div className="col-span-4">የክርስትና ስም</div>
                        <div className="col-span-4">ስልክ ቁጥር</div>
                      </div>
                      {filteredRegistry.map((m) => (
                        <div
                          key={m.id}
                          className="px-3 py-2.5 grid grid-cols-1 sm:grid-cols-12 gap-1.5 sm:items-center hover:bg-stone-900/80"
                        >
                          <div className="sm:col-span-4 font-semibold text-stone-100 truncate">
                            {m.secularName || '—'}
                          </div>
                          <div className="sm:col-span-4 text-amber-200 truncate">
                            {m.spiritualName || <span className="text-stone-500">አልተሞላም</span>}
                          </div>
                          <div className="sm:col-span-4 flex items-center gap-1.5 tabular-nums">
                            {m.phone ? (
                              <>
                                <a
                                  href={`tel:${m.phone}`}
                                  className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-mono"
                                >
                                  <Phone className="w-3 h-3 shrink-0" />
                                  <span>{m.phone}</span>
                                </a>
                                <button
                                  type="button"
                                  onClick={() => handleCopyPhone(m.id, m.phone)}
                                  className="p-1 rounded bg-stone-950 border border-stone-700 text-stone-400 hover:text-amber-300"
                                  title="ስልክ ቁጥሩን ቅዳ"
                                >
                                  {copiedPhoneId === m.id ? (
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
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* SIGN IN VIEW */}
        {mode === 'signin' && (
          <form onSubmit={handleSignIn} className="space-y-4 text-xs">
            <button
              type="button"
              disabled={loading}
              onClick={handleGoogleSignIn}
              className="w-full py-3 rounded-xl bg-stone-900 hover:bg-stone-800 border border-amber-500/60 text-amber-100 font-bold transition flex items-center justify-center gap-2.5 shadow-md disabled:opacity-50"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#EA4335" d="M12 5c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 1.09 14.97 0 12 0 7.39 0 3.4 2.64 1.44 6.5l3.66 2.84C5.98 6.81 8.75 5 12 5z" />
                <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58l3.76 2.91c2.2-2.03 3.66-5.02 3.66-8.73z" />
                <path fill="#FBBC05" d="M5.1 14.66A7.16 7.16 0 0 1 4.72 12c0-.92.16-1.82.38-2.66L1.44 6.5A11.97 11.97 0 0 0 0 12c0 1.94.46 3.77 1.44 5.5l3.66-2.84z" />
                <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.76-2.91c-1.08.72-2.45 1.16-4.17 1.16-3.25 0-6.02-1.81-6.9-4.34l-3.66 2.84C3.4 21.36 7.39 24 12 24z" />
              </svg>
              <span>በGoogle አካውንት ይግቡ (Sign in with Google)</span>
            </button>

            <div className="flex items-center gap-2 text-[11px] text-stone-500">
              <div className="flex-1 h-px bg-stone-800" />
              <span>ወይም በስልክ ቁጥር</span>
              <div className="flex-1 h-px bg-stone-800" />
            </div>

            <div>
              <label className="block text-stone-300 font-semibold mb-1">ስልክ ቁጥር</label>
              <input
                type="text"
                required
                value={loginIdentifier}
                onChange={(e) => setLoginIdentifier(e.target.value)}
                placeholder="0911..."
                className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2.5 text-stone-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-stone-300 font-semibold mb-1">የይለፍ ቃል (Password)</label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="የይለፍ ቃልዎን ያስገቡ"
                className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2.5 text-stone-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-red-950 via-amber-900 to-red-950 border border-amber-600 text-amber-200 font-bold transition flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <LogIn className="w-4 h-4" />
              <span>{loading ? 'በመግባት ላይ...' : 'ወደ አካውንት ግባ (Sign In)'}</span>
            </button>

            <div className="text-center pt-2">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  setMode('signup');
                }}
                className="text-amber-400 hover:underline font-medium"
              >
                አካውንት የለዎትም? አዲስ ይመዝገቡ (Sign Up)
              </button>
            </div>
          </form>
        )}

        {/* SIGN UP VIEW (2-Step SMS OTP Verification) */}
        {mode === 'signup' && signupStep === 1 && (
          <form onSubmit={handleRequestOtp} className="space-y-3 text-xs">
            <button
              type="button"
              disabled={loading}
              onClick={handleGoogleSignIn}
              className="w-full py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 border border-amber-500/60 text-amber-100 font-bold transition flex items-center justify-center gap-2.5 shadow-md disabled:opacity-50"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#EA4335" d="M12 5c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 1.09 14.97 0 12 0 7.39 0 3.4 2.64 1.44 6.5l3.66 2.84C5.98 6.81 8.75 5 12 5z" />
                <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58l3.76 2.91c2.2-2.03 3.66-5.02 3.66-8.73z" />
                <path fill="#FBBC05" d="M5.1 14.66A7.16 7.16 0 0 1 4.72 12c0-.92.16-1.82.38-2.66L1.44 6.5A11.97 11.97 0 0 0 0 12c0 1.94.46 3.77 1.44 5.5l3.66-2.84z" />
                <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.76-2.91c-1.08.72-2.45 1.16-4.17 1.16-3.25 0-6.02-1.81-6.9-4.34l-3.66 2.84C3.4 21.36 7.39 24 12 24z" />
              </svg>
              <span>በGoogle በቀጥታ ተመዝገብ / ግባ</span>
            </button>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-stone-300 font-semibold mb-1">ዓለማዊ ስም (መጠሪያ ሙሉ ስም) *</label>
                <input
                  type="text"
                  required
                  value={formData.fullName}
                  onChange={(e) => setFormData({ ...formData, fullName: e.target.value })}
                  placeholder="ዓለማዊ ሙሉ ስም"
                  className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
                />
              </div>

              <div>
                <label className="block text-stone-300 font-semibold mb-1">የክርስትና ስም (መንፈሳዊ ስም) *</label>
                <input
                  type="text"
                  required
                  value={formData.baptismalName}
                  onChange={(e) => setFormData({ ...formData, baptismalName: e.target.value })}
                  placeholder="ለምሳሌ፡ ወልደ ዮሐንስ"
                  className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-stone-300 font-semibold mb-1">ስልክ ቁጥር *</label>
              <input
                type="tel"
                required
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                placeholder="09... ወይም +2519..."
                className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-stone-300 font-semibold mb-1">የይለፍ ቃል (Password) *</label>
                <input
                  type="password"
                  required
                  minLength={4}
                  value={formData.password}
                  onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                  placeholder="ቢያንስ 4 ቁጥር/ፊደል"
                  className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
                />
              </div>

              <div>
                <label className="block text-stone-300 font-semibold mb-1">የአገልግሎት ድርሻ</label>
                <select
                  value={formData.role}
                  onChange={(e) => setFormData({ ...formData, role: e.target.value as UserRole })}
                  className="w-full bg-stone-900 border border-stone-700 rounded-xl px-3 py-2 text-stone-100"
                >
                  <option value="child">የንስሐ ልጅ (ምዕመን)</option>
                  <option value="deacon">ዲያቆን / አገልጋይ</option>
                  <option value="priest">ቀሲስ (የንስሐ አባት)</option>
                </select>
              </div>
            </div>

            {formData.role === 'priest' && (
              <div className="p-3 rounded-xl bg-amber-950/30 border border-amber-700/50 space-y-1.5">
                <label className="flex items-center gap-1.5 text-amber-300 font-semibold">
                  <Shield className="w-3.5 h-3.5" />
                  <span>የቀሲስ ማረጋገጫ ሚስጥር ኮድ</span>
                </label>
                <input
                  type="password"
                  required
                  value={formData.priestCode}
                  onChange={(e) => setFormData({ ...formData, priestCode: e.target.value })}
                  placeholder="የቀሲስ ማረጋገጫ ኮድ ያስገቡ"
                  className="w-full bg-stone-900 border border-amber-700/60 rounded-xl px-3 py-2 text-stone-100"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-red-950 via-amber-900 to-red-950 border border-amber-600 text-amber-200 font-bold transition flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Smartphone className="w-4 h-4" />
              <span>{loading ? 'ኮድ በመላክ ላይ...' : 'ባለ 6-አሃዝ የማረጋገጫ ኮድ ላክ (Send OTP)'}</span>
            </button>

            <div className="text-center pt-1">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  setSuccessMsg('');
                  setMode('signin');
                }}
                className="text-stone-400 hover:text-amber-300 hover:underline"
              >
                ቀደም ሲል ተመዝግበዋል? ወደ አካውንት ይግቡ
              </button>
            </div>
          </form>
        )}

        {mode === 'signup' && signupStep === 2 && (
          <form onSubmit={handleVerifyAndSignUp} className="space-y-4 text-xs">
            <div className="p-3.5 rounded-xl bg-stone-900/70 border border-amber-700/40 space-y-1.5">
              <div className="flex items-center gap-2 text-amber-200 font-bold">
                <Smartphone className="w-4 h-4 text-amber-400 shrink-0" />
                <span>የስልክ ቁጥር ማረጋገጫ ({formData.phone})</span>
              </div>
              <p className="text-stone-300 leading-relaxed">
                በSMS የተላከውን ባለ 6-አሃዝ የማረጋገጫ ኮድ ከታች ያስገቡ። ኮዱ ለ5 ደቂቃ ያገለግላል።
              </p>
            </div>

            {devOtpNotice && (
              <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-500/60 text-amber-100 flex items-center justify-between gap-2">
                <span>የSMS አቅራቢ ቁልፍ ስላልተዋቀረ የሙከራ ኮድ (Dev OTP)፡</span>
                <span className="font-mono font-extrabold text-sm text-amber-300 tracking-widest bg-stone-950 px-2.5 py-1 rounded-lg border border-amber-700/60">
                  {devOtpNotice}
                </span>
              </div>
            )}

            <div>
              <label className="block text-stone-300 font-semibold mb-1.5">ባለ 6-አሃዝ የማረጋገጫ ኮድ *</label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                maxLength={6}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="w-full bg-stone-900 border border-amber-600/60 rounded-xl px-4 py-3 text-center text-lg font-mono font-bold tracking-[0.45em] text-amber-200 focus:outline-none focus:border-amber-400"
              />
            </div>

            <button
              type="submit"
              disabled={loading || otpCode.length !== 6}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-red-950 via-amber-900 to-red-950 border border-amber-600 text-amber-200 font-bold transition disabled:opacity-50"
            >
              {loading ? 'በማረጋገጥ ላይ...' : 'አረጋግጥና ምዝገባውን አጠናቅቅ (Verify & Register)'}
            </button>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  setSuccessMsg('');
                  setSignupStep(1);
                }}
                className="inline-flex items-center gap-1 text-stone-400 hover:text-amber-300"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>ስልክ ቁጥር አስተካክል</span>
              </button>

              <button
                type="button"
                disabled={loading || resendCountdown > 0}
                onClick={() => handleRequestOtp()}
                className="inline-flex items-center gap-1.5 text-amber-400 hover:text-amber-300 disabled:text-stone-500 font-semibold"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>
                  {resendCountdown > 0
                    ? `እንደገና ላክ (${resendCountdown}ሰ)`
                    : 'ኮድ እንደገና ላክ'}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
