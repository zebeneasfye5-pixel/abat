import React, { useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Send,
  Volume2,
  VolumeX,
  BookOpen,
  Search,
  Copy,
  Check,
  Share2,
  Download,
  Zap,
  X,
  RotateCcw,
} from 'lucide-react';
import {
  GeminiChatTurn,
  getCachedOrthodoxSearch,
  streamOrthodoxSearch,
  streamSpiritualCounsel,
} from '../services/api';
import { UserProfile } from '../types';
import { formatSpiritualText } from '../utils/geezNumerals';

interface SpiritualAIAdvisorProps {
  user: UserProfile;
}

const COUNSEL_TOPICS = [
  'አጠቃላይ ኦርቶዶክስ',
  'ምሥጢራተ ቤተክርስቲያን',
  'ቀኖናና ፍትሐ ነገሥት',
  'ቅዱሳንና ታሪክ',
  'ጾም፣ ጸሎትና ቅዳሴ',
  'ንስሐና ቤተሰብ',
];

const SEARCH_CATEGORIES = [
  'ሁሉም የኦርቶዶክስ እውቀት',
  'መጽሐፍ ቅዱስ (81ዱ)',
  'አዕማደ ምሥጢርና ነገረ መለኮት',
  'ቅዱሳን፣ ስንክሳርና ገድላት',
  'ሥርዓተ ቅዳሴ፣ በዓላትና አጽዋማት',
];

function downloadAsTextFile(title: string, body: string) {
  const header = `ቀሲስ ሄኖክ - የኢትዮጵያ ኦርቶዶክስ ተዋሕዶ እውቀት ማህደር\nርዕስ: ${title}\nቀን: ${new Date().toLocaleDateString()}\n${'='.repeat(45)}\n\n`;
  const blob = new Blob(['\uFEFF' + header + body], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `qesis-henok-${Date.now().toString().slice(-6)}.txt`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export const SpiritualAIAdvisor: React.FC<SpiritualAIAdvisorProps> = ({ user }) => {
  const [prompt, setPrompt] = useState('');
  const [topic, setTopic] = useState(COUNSEL_TOPICS[0]);
  const [loading, setLoading] = useState(false);
  const [conversation, setConversation] = useState<Array<{ role: 'user' | 'priest_ai'; text: string; isError?: boolean; retryQuestion?: string }>>([
    {
      role: 'priest_ai',
      text: `በእግዚአብሔር ስም ሰላም ለእናንተ ይሁን ${user.baptismalName || 'ልጄ'}። እኔ የቀሲስ ሄኖክ ሁለንተናዊ የኢትዮጵያ ኦርቶዶክስ ተዋሕዶ እውቀት እና የኤአይ ረዳት ነኝ። በመጽሐፍ ቅዱስ፣ በነገረ መለኮት፣ በምሥጢራተ ቤተክርስቲያን፣ በፍትሐ ነገሥት፣ በቅዱሳን ታሪክ፣ በቅዳሴ፣ በጾምና በንስሐ ዙሪያ ያለዎትን ማንኛውንም ጥያቄ ይጠይቁኝ — መልሱ በፍጥነት በቀጥታ ይታያል።`,
    },
  ]);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [sharedKey, setSharedKey] = useState<string | null>(null);

  // Ultra-Fast Automatic Orthodox Knowledge Search + Multi-Turn Follow-up Memory
  const [scriptureQuery, setScriptureQuery] = useState('');
  const [followUpQuery, setFollowUpQuery] = useState('');
  const [searchCategory, setSearchCategory] = useState(SEARCH_CATEGORIES[0]);
  const [autoSearchEnabled, setAutoSearchEnabled] = useState(true);
  const [searchMessages, setSearchMessages] = useState<
    Array<{ role: 'user' | 'model'; text: string; isError?: boolean; retryQuestion?: string }>
  >([]);
  const [scriptureLoading, setScriptureLoading] = useState(false);

  const chatAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchLocalCacheRef = useRef<Map<string, string>>(new Map());
  const lastExecutedSearchKeyRef = useRef<string>('');
  const chatScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const searchScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const promptInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const followUpInputRef = useRef<HTMLInputElement | null>(null);

  const presetQuestions = [
    'ሰባቱ ምሥጢራተ ቤተክርስቲያን ምንድን ናቸው?',
    'የንስሐ ጸሎትና ቀኖና እንዴት ይፈጸማል?',
    'አምስቱ አዕማደ ምሥጢር በዝርዝር',
    'የቅድስት ድንግል ማርያም ነገረ ማርያም በኦርቶዶክስ',
    'የሰባቱ አጽዋማት ስምና ትርጉም',
  ];

  const quickSearchTopics = [
    'ምሥጢረ ሥላሴ',
    'ቅዱስ ያሬድ እና ዜማ',
    'ጥምቀት እና ሜሮን',
    'ጾመ ነነዌ እና ዐቢይ ጾም',
    'ፍትሐ ነገሥት',
    'መዝሙረ ዳዊት 51',
  ];

  const followUpPrompts = [
    'ተጨማሪ ማብራሪያ ስጠኝ',
    'የመጽሐፍ ቅዱስ ማስረጃውን ጥቀስልኝ',
    'በቀላል አማርኛ አስረዳኝ',
  ];

  useEffect(() => {
    const el = chatScrollContainerRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }, [conversation]);

  useEffect(() => {
    const el = searchScrollContainerRef.current;
    if (!el || searchMessages.length === 0) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }, [searchMessages]);

  const handleAsk = async (userQuestion?: string) => {
    const q = (userQuestion ?? prompt).trim();
    if (!q || loading) return;

    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    const isRetryingLastError =
      Boolean(userQuestion) &&
      conversation.length >= 2 &&
      Boolean(conversation[conversation.length - 1]?.isError) &&
      conversation[conversation.length - 1]?.retryQuestion === q;

    const baseConversation = isRetryingLastError ? conversation.slice(0, -2) : conversation;

    const history: GeminiChatTurn[] = baseConversation
      .slice(1)
      .filter((m) => m.text.trim() && !m.isError)
      .map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        text: m.text,
      }));

    setConversation([...baseConversation, { role: 'user', text: q }, { role: 'priest_ai', text: '', retryQuestion: q }]);
    if (!userQuestion) setPrompt('');
    setLoading(true);

    try {
      await streamSpiritualCounsel(
        q,
        topic,
        user.baptismalName,
        (accumulated) => {
          setConversation((prev) => {
            const copy = [...prev];
            if (copy.length > 0 && copy[copy.length - 1].role === 'priest_ai') {
              copy[copy.length - 1] = { role: 'priest_ai', text: accumulated };
            }
            return copy;
          });
        },
        controller.signal,
        history
      );
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setConversation((prev) => {
        const copy = [...prev];
        if (copy.length > 0 && copy[copy.length - 1].role === 'priest_ai') {
          copy[copy.length - 1] = {
            role: 'priest_ai',
            text: `⚠️ ${err?.message || 'ከኤአይ ሰርቨር ጋር መገናኘት አልተቻለም። እባክዎ የGEMINI_API_KEY መሞላቱን ያረጋግጡ።'}`,
            isError: true,
            retryQuestion: q,
          };
        }
        return copy;
      });
    } finally {
      if (chatAbortRef.current === controller) {
        setLoading(false);
      }
    }
  };

  const executeOrthodoxSearch = async (
    queryText: string,
    cat = searchCategory,
    options?: { resetThread?: boolean; keepInput?: boolean; isFollowUp?: boolean }
  ) => {
    const clean = queryText.trim();
    if (clean.length < 2) return;

    const resetThread = Boolean(options?.resetThread);
    const isRetryingLastError =
      !resetThread &&
      searchMessages.length >= 2 &&
      Boolean(searchMessages[searchMessages.length - 1]?.isError) &&
      searchMessages[searchMessages.length - 1]?.retryQuestion === clean;

    const baseMessages = resetThread
      ? []
      : isRetryingLastError
      ? searchMessages.slice(0, -2)
      : searchMessages;
    const history: GeminiChatTurn[] = baseMessages
      .filter((m) => m.text.trim() && !m.isError)
      .map((m) => ({ role: m.role, text: m.text }));

    const localKey = `${cat}:${clean.toLowerCase()}`;
    if (history.length === 0) {
      lastExecutedSearchKeyRef.current = localKey;
      const memCached = searchLocalCacheRef.current.get(localKey);
      const storageCached = memCached ?? getCachedOrthodoxSearch(cat, clean);
      if (storageCached) {
        searchAbortRef.current?.abort();
        searchLocalCacheRef.current.set(localKey, storageCached);
        setScriptureLoading(false);
        setSearchMessages([
          { role: 'user', text: clean },
          { role: 'model', text: storageCached },
        ]);
        if (options?.isFollowUp) setFollowUpQuery('');
        else if (!options?.keepInput) setScriptureQuery('');
        return;
      }
    }

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;

    if (options?.isFollowUp) {
      setFollowUpQuery('');
    } else if (!options?.keepInput) {
      setScriptureQuery('');
    }
    setScriptureLoading(true);
    setSearchMessages([
      ...baseMessages,
      { role: 'user', text: clean },
      { role: 'model', text: '', retryQuestion: clean },
    ]);

    let finalAccumulated = '';
    try {
      finalAccumulated = await streamOrthodoxSearch(
        clean,
        cat,
        (accumulated) => {
          if (searchAbortRef.current !== controller) return;
          setSearchMessages((prev) => {
            const copy = [...prev];
            if (copy.length > 0 && copy[copy.length - 1].role === 'model') {
              copy[copy.length - 1] = { role: 'model', text: accumulated };
            }
            return copy;
          });
        },
        controller.signal,
        history
      );
      if (history.length === 0 && finalAccumulated && !finalAccumulated.startsWith('⚠️')) {
        searchLocalCacheRef.current.set(localKey, finalAccumulated);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || searchAbortRef.current !== controller) return;
      setSearchMessages((prev) => {
        const copy = [...prev];
        if (copy.length > 0 && copy[copy.length - 1].role === 'model') {
          copy[copy.length - 1] = {
            role: 'model',
            text: `⚠️ ${err?.message || 'መረጃውን ከኤአይ ማምጣት አልተቻለም።'}`,
            isError: true,
            retryQuestion: clean,
          };
        }
        return copy;
      });
    } finally {
      if (searchAbortRef.current === controller) {
        setScriptureLoading(false);
      }
    }
  };

  // Automatic Instant Debounced Search (triggers on every new typed query >= 2 chars, even with prior results shown)
  useEffect(() => {
    if (!autoSearchEnabled) return;
    const trimmed = scriptureQuery.trim();
    if (trimmed.length < 2) return;
    const key = `${searchCategory}:${trimmed.toLowerCase()}`;
    if (key === lastExecutedSearchKeyRef.current) return;

    const hasInstantLocal =
      searchLocalCacheRef.current.has(key) || Boolean(getCachedOrthodoxSearch(searchCategory, trimmed));
    const delayMs = hasInstantLocal ? 0 : 350;

    const timer = setTimeout(() => {
      executeOrthodoxSearch(trimmed, searchCategory, { resetThread: true, keepInput: true });
    }, delayMs);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptureQuery, searchCategory, autoSearchEnabled]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = scriptureQuery.trim();
    if (clean.length < 2) return;
    executeOrthodoxSearch(clean, searchCategory, { resetThread: true, keepInput: true });
  };

  const handleFollowUpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (scriptureLoading || !followUpQuery.trim()) return;
    executeOrthodoxSearch(followUpQuery, searchCategory, { resetThread: false, isFollowUp: true });
  };

  const handleSpeech = (text: string) => {
    if ('speechSynthesis' in window) {
      if (isSpeaking) {
        window.speechSynthesis.cancel();
        setIsSpeaking(false);
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'am-ET';
      utterance.rate = 0.95;
      utterance.onend = () => setIsSpeaking(false);
      utterance.onerror = () => setIsSpeaking(false);
      setIsSpeaking(true);
      window.speechSynthesis.speak(utterance);
    }
  };

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {}
  };

  const handleShare = async (title: string, text: string, key: string) => {
    const shareBody = `${title}\n\n${text}\n\nምንጭ፡ ቀሲስ ሄኖክ`;
    if (navigator.share) {
      try {
        await navigator.share({ title, text: shareBody, url: window.location.origin });
        setSharedKey(key);
        setTimeout(() => setSharedKey(null), 2000);
        return;
      } catch {}
    }
    await handleCopy(`${shareBody}\n${window.location.origin}`, key);
    setSharedKey(key);
    setTimeout(() => setSharedKey(null), 2000);
  };

  const handleDownloadFullChat = () => {
    const transcript = conversation
      .filter((m) => m.text.trim())
      .map(
        (m) =>
          `[${m.role === 'user' ? user.baptismalName || 'ጠያቂ' : 'ቀሲስ ሄኖክ AI'}]\n${
            m.role === 'priest_ai' ? formatSpiritualText(m.text) : m.text
          }`
      )
      .join('\n\n------------------------------\n\n');
    downloadAsTextFile('የኤአይ መንፈሳዊ ውይይት ማህደር', transcript);
  };

  const handleClearPrompt = () => {
    setPrompt('');
    promptInputRef.current?.focus();
  };

  const handleClearSearch = () => {
    searchAbortRef.current?.abort();
    lastExecutedSearchKeyRef.current = '';
    setScriptureQuery('');
    setScriptureLoading(false);
    searchInputRef.current?.focus();
  };

  const handleResetSearchThread = () => {
    searchAbortRef.current?.abort();
    lastExecutedSearchKeyRef.current = '';
    setScriptureQuery('');
    setFollowUpQuery('');
    setSearchMessages([]);
    setScriptureLoading(false);
    searchInputRef.current?.focus();
  };

  const handleDownloadSearchThread = () => {
    const transcript = searchMessages
      .filter((m) => m.text.trim())
      .map((m) => `[${m.role === 'user' ? 'ጥያቄ' : 'የኦርቶዶክስ እውቀት ማህደር'}]\n${formatSpiritualText(m.text)}`)
      .join('\n\n------------------------------\n\n');
    const firstTopic = searchMessages[0]?.text || 'የኦርቶዶክስ እውቀት';
    downloadAsTextFile(firstTopic, transcript);
  };

  const handleClearConversation = () => {
    chatAbortRef.current?.abort();
    setLoading(false);
    setPrompt('');
    setConversation([
      {
        role: 'priest_ai',
        text: `ሰላም ${user.baptismalName || 'ልጄ'}። የቀድሞ ውይይቱ ጸድቷል፤ አዲስ መንፈሳዊ ጥያቄ መጻፍ ይችላሉ።`,
      },
    ]);
    promptInputRef.current?.focus();
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* Title Header */}
      <div className="p-5 sm:p-6 rounded-2xl bg-gradient-to-r from-stone-900 via-amber-950/40 to-stone-900 border border-amber-800/40 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-950/80 border border-amber-700/50 text-amber-300 text-xs font-bold">
              <Zap className="w-3.5 h-3.5 text-amber-400" />
              <span>እጅግ ፈጣን ቀጥታ የኦርቶዶክስ እውቀት ኤአይ (Streaming)</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-heading font-extrabold text-amber-100 mt-2">
              የቀሲስ ሄኖክ ሁለንተናዊ የኦርቶዶክስ እውቀት ማህደር
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleClearConversation}
              className="px-3 py-2 rounded-xl bg-stone-950 hover:bg-red-950/60 border border-stone-700 hover:border-red-700/60 text-stone-200 hover:text-red-200 text-xs font-extrabold inline-flex items-center gap-1.5 transition"
              title="ውይይቱን በአንድ ንክኪ አጽዳ"
            >
              <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
              <span>ውይይት አጽዳ</span>
            </button>
            <button
              onClick={handleDownloadFullChat}
              className="px-3.5 py-2 rounded-xl bg-stone-950 hover:bg-stone-800 border border-amber-600/60 text-amber-200 text-xs font-extrabold inline-flex items-center gap-2 transition"
            >
              <Download className="w-4 h-4 text-amber-400" />
              <span>ሙሉ ውይይቱን ዳውንሎድ አድርግ</span>
            </button>
          </div>
        </div>

        {/* Comprehensive Orthodox Topic Selector Tabs */}
        <div className="flex flex-wrap gap-1.5 p-1.5 bg-stone-950 rounded-xl border border-stone-800 text-xs">
          {COUNSEL_TOPICS.map((t) => (
            <button
              key={t}
              onClick={() => setTopic(t)}
              className={`px-3 py-1.5 rounded-lg transition font-bold ${
                topic === t
                  ? 'bg-amber-800 text-amber-100 border border-amber-500/60 shadow'
                  : 'text-stone-300 hover:text-amber-200'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {/* Main Grid: Live Streaming Counsel & Comprehensive Orthodox Search */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column (7 cols): Interactive Streaming Dialogue */}
        <div className="lg:col-span-7 flex flex-col h-[640px] rounded-2xl bg-stone-900/70 border border-amber-900/40 overflow-hidden shadow-xl">
          {/* Conversation Stream */}
          <div ref={chatScrollContainerRef} className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
            {conversation.map((msg, idx) => (
              <div
                key={idx}
                className={`flex gap-3 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {msg.role === 'priest_ai' && (
                  <div className="w-9 h-9 rounded-full bg-amber-950 border border-amber-500/70 flex items-center justify-center text-amber-200 font-extrabold shrink-0 text-sm">
                    ሄ
                  </div>
                )}

                <div
                  className={`max-w-[88%] sm:max-w-[80%] p-4 rounded-2xl text-sm leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-amber-950/90 text-amber-100 border border-amber-700/70 rounded-br-none font-bold'
                      : 'bg-stone-950/95 text-stone-100 border border-stone-800 rounded-bl-none shadow-md'
                  }`}
                >
                  {msg.text ? (
                    <p className="whitespace-pre-wrap font-semibold">
                      {msg.role === 'priest_ai' ? formatSpiritualText(msg.text) : msg.text}
                    </p>
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-amber-300 font-bold">
                      <Sparkles className="w-4 h-4 animate-spin text-amber-400" />
                      <span>በፍጥነት በመመለስ ላይ...</span>
                    </div>
                  )}

                  {msg.role === 'priest_ai' && msg.text && (
                    <div className="flex flex-wrap items-center gap-2 mt-3 pt-2.5 border-t border-stone-800/80 text-xs text-stone-300">
                      {msg.isError && msg.retryQuestion && (
                        <button
                          type="button"
                          onClick={() => handleAsk(msg.retryQuestion)}
                          disabled={loading}
                          className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-stone-950 flex items-center gap-1.5 transition font-extrabold"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>እንደገና ሞክር</span>
                        </button>
                      )}
                      <button
                        onClick={() => handleSpeech(msg.text)}
                        className="px-2 py-1 rounded-lg bg-stone-900 hover:bg-stone-800 hover:text-amber-200 flex items-center gap-1 transition font-bold"
                      >
                        {isSpeaking ? (
                          <VolumeX className="w-3.5 h-3.5 text-red-400" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                        )}
                        <span>{isSpeaking ? 'አቁም' : 'አድምጥ'}</span>
                      </button>
                      <button
                        onClick={() => handleCopy(formatSpiritualText(msg.text), `chat-${idx}`)}
                        className="px-2 py-1 rounded-lg bg-stone-900 hover:bg-stone-800 hover:text-amber-200 flex items-center gap-1 transition font-bold"
                      >
                        {copiedKey === `chat-${idx}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedKey === `chat-${idx}` ? 'ተቀድቷል' : 'ቅዳ'}</span>
                      </button>
                      <button
                        onClick={() =>
                          handleShare(
                            'የቀሲስ ሄኖክ የኦርቶዶክስ ትምህርት',
                            formatSpiritualText(msg.text),
                            `share-chat-${idx}`
                          )
                        }
                        className="px-2 py-1 rounded-lg bg-stone-900 hover:bg-stone-800 hover:text-amber-200 flex items-center gap-1 transition font-bold"
                      >
                        <Share2 className="w-3.5 h-3.5 text-sky-400" />
                        <span>{sharedKey === `share-chat-${idx}` ? 'ሼር ተደርጓል' : 'ሼር'}</span>
                      </button>
                      <button
                        onClick={() => downloadAsTextFile(topic, formatSpiritualText(msg.text))}
                        className="px-2 py-1 rounded-lg bg-stone-900 hover:bg-stone-800 hover:text-emerald-300 flex items-center gap-1 transition font-bold"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-400" />
                        <span>ዳውንሎድ</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Quick Preset Questions */}
          <div className="p-2.5 bg-stone-950/90 border-t border-stone-800 flex items-center gap-1.5 overflow-x-auto">
            {presetQuestions.map((pq, i) => (
              <button
                key={i}
                onClick={() => handleAsk(pq)}
                className="px-3 py-1.5 rounded-lg bg-stone-900 border border-stone-700/70 text-xs text-stone-200 font-bold whitespace-nowrap hover:text-amber-200 hover:border-amber-500 transition"
              >
                {pq}
              </button>
            ))}
          </div>

          {/* User Input Bar with 1-Tap Clear Button */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAsk();
            }}
            className="p-3 bg-stone-950 border-t border-stone-800 flex gap-2"
          >
            <div className="relative flex-1 flex items-center">
              <input
                ref={promptInputRef}
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="ማንኛውንም የኦርቶዶክስ እምነት፣ ቀኖና፣ ታሪክ ወይም መንፈሳዊ ጥያቄ ይጻፉ..."
                className="w-full bg-stone-900 border border-stone-700 rounded-xl pl-4 pr-20 py-3 text-sm text-stone-100 placeholder-stone-400 focus:outline-none focus:border-amber-500"
              />
              {prompt.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearPrompt}
                  className="absolute right-2 px-2.5 py-1 rounded-lg bg-stone-800 hover:bg-red-950 border border-stone-600 hover:border-red-500 text-amber-200 hover:text-red-200 text-xs font-extrabold flex items-center gap-1 transition"
                  title="የጻፉትን አጽዳ (Clear)"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>አጽዳ</span>
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={loading || !prompt.trim()}
              className="px-5 py-3 rounded-xl bg-gradient-to-r from-red-900 to-amber-800 border border-amber-500 text-white font-extrabold text-sm hover:border-amber-300 disabled:opacity-50 transition flex items-center gap-1.5 shrink-0"
            >
              <Send className="w-4 h-4" />
              <span>ጠይቅ</span>
            </button>
          </form>
        </div>

        {/* Right Column (5 cols): Ultra-Fast Auto Orthodox Encyclopedia Search + Share + Download */}
        <div className="lg:col-span-5 space-y-4">
          <div className="p-5 rounded-2xl bg-stone-900/70 border border-amber-900/40 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-amber-400 shrink-0" />
                <h3 className="text-base sm:text-lg font-extrabold font-heading text-amber-100">
                  ሁለንተናዊ የኦርቶዶክስ እውቀት ፍለጋ
                </h3>
              </div>

              <button
                type="button"
                onClick={() => setAutoSearchEnabled((v) => !v)}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-extrabold shrink-0 transition ${
                  autoSearchEnabled
                    ? 'bg-emerald-950/80 border-emerald-500/70 text-emerald-300'
                    : 'bg-stone-950 border-stone-700 text-stone-400'
                }`}
              >
                {autoSearchEnabled ? '⚡ Auto-Search: በርቷል' : 'Auto-Search: ጠፍቷል'}
              </button>
            </div>

            <p className="text-xs text-stone-300 font-semibold">
              መጻፍ ሲጀምሩ መልሱን በራሱ (Automatically) በፍጥነት ያመነጫል — ከታችም የቀደመውን መልስ ሳይረሳ ተጨማሪ ጥያቄ መጠየቅ ይችላሉ።
            </p>

            {/* Category Selector */}
            <select
              value={searchCategory}
              onChange={(e) => setSearchCategory(e.target.value)}
              className="w-full bg-stone-950 border border-stone-700 rounded-xl px-3 py-2 text-xs text-amber-200 font-bold focus:outline-none focus:border-amber-500"
            >
              {SEARCH_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  ዘርፍ: {c}
                </option>
              ))}
            </select>

            <form onSubmit={handleSearchSubmit} className="flex gap-2">
              <div className="relative flex-1 flex items-center">
                <Search className="w-4 h-4 absolute left-3 text-stone-400 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={scriptureQuery}
                  onChange={(e) => setScriptureQuery(e.target.value)}
                  placeholder="ርዕስ ወይም ቃል ይጻፉ (ምሳሌ፡ ሥላሴ፣ ጾም፣ ጥምቀት...) — በራሱ ያመነጫል"
                  className="w-full bg-stone-950 border border-stone-700 rounded-xl pl-9 pr-20 py-2.5 text-sm text-stone-100 placeholder-stone-500 focus:outline-none focus:border-amber-500"
                />
                {scriptureQuery.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    className="absolute right-1.5 px-2 py-1 rounded-lg bg-stone-900 hover:bg-red-950 border border-stone-700 hover:border-red-500 text-amber-200 hover:text-red-200 text-xs font-extrabold flex items-center gap-1 transition"
                    title="የተጻፈውን አጽዳ (Clear)"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>አጽዳ</span>
                  </button>
                )}
              </div>
              <button
                type="submit"
                disabled={scriptureQuery.trim().length < 2}
                className="px-4 py-2.5 rounded-xl bg-amber-700 hover:bg-amber-600 border border-amber-500 text-stone-950 text-xs font-extrabold disabled:opacity-50 transition shrink-0"
              >
                ፈልግ
              </button>
            </form>

            {/* Quick Tap Topics (starts a fresh topic search automatically & shows in input) */}
            <div className="flex flex-wrap gap-1.5">
              {quickSearchTopics.map((qt) => (
                <button
                  key={qt}
                  type="button"
                  onClick={() => {
                    setScriptureQuery(qt);
                    executeOrthodoxSearch(qt, searchCategory, { resetThread: true, keepInput: true });
                  }}
                  className="px-2.5 py-1 rounded-lg bg-stone-950 hover:bg-amber-950/60 border border-stone-800 hover:border-amber-600/50 text-[11px] text-amber-200 font-bold transition"
                >
                  {qt}
                </button>
              ))}
            </div>

            {/* Live Contextual Multi-Turn Search Thread */}
            {searchMessages.length > 0 ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-amber-950/40 border border-amber-800/40 text-[11px]">
                  <span className="text-amber-200 font-bold">
                    የቀድሞውን ጥያቄና መልስ ያስታውሳል — ተጨማሪ ጥያቄ ከታች መጠየቅ ይችላሉ
                  </span>
                  <button
                    type="button"
                    onClick={handleResetSearchThread}
                    className="px-2.5 py-1 rounded-lg bg-stone-950 hover:bg-red-950/70 border border-stone-700 hover:border-red-600/60 text-stone-200 hover:text-red-200 font-extrabold inline-flex items-center gap-1 shrink-0 transition"
                  >
                    <RotateCcw className="w-3 h-3 text-amber-400" />
                    <span>አዲስ ፍለጋ</span>
                  </button>
                </div>

                <div
                  ref={searchScrollContainerRef}
                  className="p-3.5 rounded-xl bg-stone-950 border border-stone-800 space-y-3 max-h-[380px] overflow-y-auto"
                >
                  {searchMessages.map((item, idx) =>
                    item.role === 'user' ? (
                      <div key={idx} className="flex justify-end">
                        <div className="max-w-[90%] px-3.5 py-2 rounded-xl rounded-br-none bg-amber-950/80 border border-amber-700/60 text-xs sm:text-sm text-amber-100 font-bold">
                          {item.text}
                        </div>
                      </div>
                    ) : (
                      <div key={idx} className="space-y-2">
                        <div className="p-3 rounded-xl rounded-tl-none bg-stone-900/90 border border-stone-800 text-sm text-stone-100 whitespace-pre-wrap leading-relaxed font-semibold">
                          {item.text ? (
                            formatSpiritualText(item.text)
                          ) : (
                            <span className="text-amber-300 animate-pulse text-xs inline-flex items-center gap-1.5">
                              <Sparkles className="w-3.5 h-3.5 animate-spin text-amber-400" />
                              ከኦርቶዶክስ እውቀት ማህደር በፍጥነት በማመንጨት ላይ...
                            </span>
                          )}
                        </div>

                        {item.text && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            {item.isError && item.retryQuestion && (
                              <button
                                type="button"
                                onClick={() => executeOrthodoxSearch(item.retryQuestion!, searchCategory)}
                                disabled={scriptureLoading}
                                className="py-1 px-2.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-stone-950 font-extrabold inline-flex items-center gap-1 transition"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>እንደገና ሞክር</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleCopy(formatSpiritualText(item.text), `search-copy-${idx}`)}
                              className="py-1 px-2.5 rounded-lg bg-stone-900 hover:bg-stone-800 border border-stone-700 text-stone-200 font-bold inline-flex items-center gap-1 transition"
                            >
                              {copiedKey === `search-copy-${idx}` ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>{copiedKey === `search-copy-${idx}` ? 'ተቀድቷል' : 'ቅዳ'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleShare(
                                  `ኦርቶዶክሳዊ እውቀት`,
                                  formatSpiritualText(item.text),
                                  `search-share-${idx}`
                                )
                              }
                              className="py-1 px-2.5 rounded-lg bg-sky-950/70 hover:bg-sky-900 border border-sky-700/60 text-sky-200 font-bold inline-flex items-center gap-1 transition"
                            >
                              <Share2 className="w-3 h-3" />
                              <span>{sharedKey === `search-share-${idx}` ? 'ተጋርቷል!' : 'ሼር'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  )}
                </div>

                {/* Quick Follow-Up Chips & Inline Contextual Follow-up Input */}
                {!scriptureLoading && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {followUpPrompts.map((fp) => (
                        <button
                          key={fp}
                          type="button"
                          onClick={() =>
                            executeOrthodoxSearch(fp, searchCategory, { resetThread: false, isFollowUp: true })
                          }
                          className="px-2.5 py-1 rounded-lg bg-amber-950/50 hover:bg-amber-900/70 border border-amber-700/50 text-[11px] text-amber-200 font-bold transition"
                        >
                          + {fp}
                        </button>
                      ))}
                    </div>
                    <form onSubmit={handleFollowUpSubmit} className="flex gap-1.5">
                      <input
                        ref={followUpInputRef}
                        type="text"
                        value={followUpQuery}
                        onChange={(e) => setFollowUpQuery(e.target.value)}
                        placeholder="ተከታይ ጥያቄ ይጻፉ (ያለፈውን መልስ ሳይረሳ)..."
                        className="flex-1 bg-stone-950 border border-stone-700 rounded-xl px-3 py-2 text-xs text-stone-100 placeholder-stone-500 focus:outline-none focus:border-amber-500"
                      />
                      <button
                        type="submit"
                        disabled={scriptureLoading || !followUpQuery.trim()}
                        className="px-3 py-2 rounded-xl bg-amber-800 hover:bg-amber-700 border border-amber-600/60 text-amber-100 text-xs font-extrabold disabled:opacity-50 transition shrink-0"
                      >
                        ተጨማሪ ጠይቅ
                      </button>
                    </form>
                  </div>
                )}

                {/* Thread Download Bar */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={handleDownloadSearchThread}
                    className="flex-1 py-2 px-3 rounded-xl bg-emerald-950/70 hover:bg-emerald-900 border border-emerald-700/60 text-emerald-200 font-bold inline-flex items-center justify-center gap-1.5 transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>ሙሉውን ማብራሪያ ዳውንሎድ (.txt)</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl bg-stone-950/70 border border-stone-800 text-xs text-stone-300 space-y-2">
                <p className="font-extrabold text-amber-300">በቀላሉ ጠቅ አድርገው ወይም መጻፍ ሲጀምሩ በራሱ ያመነጫል፡</p>
                <ul className="space-y-1 list-disc list-inside font-bold">
                  <li>ምሥጢረ ሥላሴና አምስቱ አዕማደ ምሥጢር</li>
                  <li>ሰባቱ ምሥጢራተ ቤተክርስቲያን</li>
                  <li>ፍትሐ ነገሥትና የንስሐ ቀኖና</li>
                  <li>የቅዱሳን ገድል፣ ስንክሳርና ነገረ ማርያም</li>
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
