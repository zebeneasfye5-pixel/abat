import React from 'react';
import { Menu, User, Flame, WifiOff, Video, Sparkles } from 'lucide-react';
import { UserProfile } from '../types';

export type FrontViewMode = 'both' | 'assembly' | 'ai-advisor';

interface NavbarProps {
  frontView: FrontViewMode;
  setFrontView: (mode: FrontViewMode) => void;
  user: UserProfile;
  liveCount: number;
  onOpenAuth: () => void;
  onOpenDashboard: () => void;
  isOnline: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  frontView,
  setFrontView,
  user,
  liveCount,
  onOpenAuth,
  onOpenDashboard,
  isOnline,
}) => {
  return (
    <header className="sticky top-0 z-40 bg-[#070A10]/95 backdrop-blur-md border-b border-slate-800/80 transition-all">
      <div className="max-w-5xl mx-auto px-3 sm:px-5">
        <div className="flex items-center justify-between h-16 gap-2 sm:gap-4">
          {/* Zone 1: 3-Bar Super Dashboard Trigger + Brand */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={onOpenDashboard}
              title="ሙሉ ዳሽቦርድ (ሚስጥር ቤት፣ ዋሌት፣ ጸሎትና መቆጣጠሪያ)"
              aria-label="ሙሉ ዳሽቦርድ ክፈት"
              className="w-11 h-11 shrink-0 rounded-xl bg-[#131926] border border-slate-700/70 text-amber-400 hover:border-amber-500/60 hover:text-amber-300 flex items-center justify-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <Menu className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setFrontView('both')}
              className="flex items-center gap-2 text-left group min-w-0"
            >
              <div className="w-10 h-10 shrink-0 rounded-xl bg-gradient-to-br from-[#1B120C] via-[#131926] to-[#0B0F17] border border-amber-500/50 flex items-center justify-center shadow-inner group-hover:border-amber-400 transition-colors">
                <Flame className="w-5 h-5 text-amber-400" />
              </div>
              <span className="text-base sm:text-xl font-bold font-heading text-slate-100 tracking-wide whitespace-nowrap truncate">
                ቀሲስ ሄኖክ
              </span>
            </button>
          </div>

          {/* Zone 2: Desktop Mode Switcher (Zoom Meeting & AI Text Generator Only) */}
          <nav className="hidden md:flex items-center gap-1 p-1 rounded-xl bg-[#0D111A] border border-slate-800/90 text-xs font-bold">
            <button
              type="button"
              onClick={() => setFrontView('both')}
              className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition ${
                frontView === 'both'
                  ? 'bg-amber-500 text-stone-950'
                  : 'text-slate-300 hover:text-amber-300'
              }`}
            >
              ሁለቱም
            </button>
            <button
              type="button"
              onClick={() => setFrontView('assembly')}
              className={`px-3 py-1.5 rounded-lg whitespace-nowrap inline-flex items-center gap-1.5 transition ${
                frontView === 'assembly'
                  ? 'bg-amber-500 text-stone-950'
                  : 'text-slate-300 hover:text-amber-300'
              }`}
            >
              <Video className="w-3.5 h-3.5" />
              <span>ዙም ጉባኤ</span>
            </button>
            <button
              type="button"
              onClick={() => setFrontView('ai-advisor')}
              className={`px-3 py-1.5 rounded-lg whitespace-nowrap inline-flex items-center gap-1.5 transition ${
                frontView === 'ai-advisor'
                  ? 'bg-amber-500 text-stone-950'
                  : 'text-slate-300 hover:text-amber-300'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>ኤአይ የጽሑፍ አመንጪ</span>
            </button>
          </nav>

          {/* Zone 3: Live Count Pill & Auth/Profile */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {!isOnline && (
              <span
                title="ከኢንተርኔት ውጪ"
                className="p-2 rounded-lg bg-amber-950/80 border border-amber-600/50 text-amber-300"
              >
                <WifiOff className="w-4 h-4" />
              </span>
            )}

            <button
              type="button"
              onClick={() => setFrontView('assembly')}
              title="የቀጥታ ዙም ጉባኤ ተሳታፊዎች"
              className="h-10 px-2.5 sm:px-3 rounded-xl bg-[#0D151B] border border-emerald-700/50 text-emerald-300 text-xs font-extrabold inline-flex items-center gap-1.5 hover:border-emerald-500/70 transition"
            >
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <span className="tabular-nums whitespace-nowrap">{liveCount} Live</span>
            </button>

            <button
              type="button"
              onClick={onOpenAuth}
              className="h-10 px-2.5 sm:px-3 rounded-xl bg-[#131926] border border-slate-700/80 hover:border-amber-500/60 text-amber-200 transition text-xs font-bold inline-flex items-center gap-1.5"
            >
              <div className="w-5 h-5 shrink-0 rounded-full bg-amber-500/20 flex items-center justify-center text-amber-300 font-bold border border-amber-500/40">
                {user.isAuthenticated ? (
                  user.baptismalName.charAt(0)
                ) : (
                  <User className="w-3 h-3" />
                )}
              </div>
              <span className="whitespace-nowrap max-w-[64px] sm:max-w-[110px] truncate">
                {user.isAuthenticated ? user.baptismalName : 'ግባ'}
              </span>
            </button>
          </div>
        </div>

        {/* Mobile Compact Switcher Bar (Zoom Meeting / AI / Both) */}
        <div className="md:hidden pb-2.5 flex items-center gap-1.5 text-[11px] font-bold">
          <button
            type="button"
            onClick={() => setFrontView('both')}
            className={`flex-1 py-1.5 px-2 rounded-lg border whitespace-nowrap transition ${
              frontView === 'both'
                ? 'bg-amber-500 text-stone-950 border-amber-400'
                : 'bg-[#0D111A] text-slate-300 border-slate-800'
            }`}
          >
            ሁለቱም
          </button>
          <button
            type="button"
            onClick={() => setFrontView('assembly')}
            className={`flex-1 py-1.5 px-2 rounded-lg border inline-flex items-center justify-center gap-1 whitespace-nowrap transition ${
              frontView === 'assembly'
                ? 'bg-amber-500 text-stone-950 border-amber-400'
                : 'bg-[#0D111A] text-slate-300 border-slate-800'
            }`}
          >
            <Video className="w-3 h-3" />
            <span>ዙም ጉባኤ</span>
          </button>
          <button
            type="button"
            onClick={() => setFrontView('ai-advisor')}
            className={`flex-1 py-1.5 px-2 rounded-lg border inline-flex items-center justify-center gap-1 whitespace-nowrap transition ${
              frontView === 'ai-advisor'
                ? 'bg-amber-500 text-stone-950 border-amber-400'
                : 'bg-[#0D111A] text-slate-300 border-slate-800'
            }`}
          >
            <Sparkles className="w-3 h-3" />
            <span>ኤአይ ጽሑፍ</span>
          </button>
        </div>
      </div>
    </header>
  );
};
