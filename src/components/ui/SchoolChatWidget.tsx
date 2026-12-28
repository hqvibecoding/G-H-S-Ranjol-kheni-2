import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Bot, GraduationCap, Loader2, Send, Sparkles, Square, X } from 'lucide-react';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  isStreaming?: boolean;
}

const QUICK_PROMPTS = [
  'Total Students & Classes?',
  'Why choose GHS Ranjolkheni?',
  'Teacher List & Subjects?',
  'SSLC Results & Highlights?',
  'कक्षा और शिक्षक जानकारी?',
  'ಯಾವ ತರಗತಿಗಳು ಇವೆ?',
];

export function SchoolChatWidget() {
  const [isOpen, setIsOpen] = useState(false);
  const INITIAL_QUICK_PROMPTS = [
    'Total Students & Classes?',
    'Why choose GHS Ranjolkheni?',
    'Teacher List & Subjects?',
    'SSLC Results & Highlights?',
    'कक्षा और शिक्षक जानकारी?',
    'ಯಾವ ತರಗತಿಗಳು ಇವೆ?',
  ];
  const [quickPrompts, setQuickPrompts] = useState<string[]>(INITIAL_QUICK_PROMPTS);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'assistant',
      content: '👋 Namaste! Welcome to Government High School Ranjolkheni. How can I assist you today? 😊',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    if (isOpen) {
      scrollToBottom();
    }
  }, [isOpen, messages]);

  const handleSend = async (textToSend?: string) => {
    const query = (textToSend ?? input).trim();
    if (!query || loading) return;

    if (textToSend) {
      setQuickPrompts((prev) => prev.filter((p) => p !== textToSend));
    }

    const userMsg: ChatMessage = { role: 'user', content: query };
    const nextMessages = [...messages.map(m => ({ role: m.role, content: m.content })), userMsg];
    setMessages(nextMessages);
    if (!textToSend) setInput('');
    setLoading(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const assistantIndex = nextMessages.length;
    setMessages((prev) => [...prev, { role: 'assistant', content: '', isStreaming: true }]);

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: nextMessages }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error('Failed to connect to AI assistant.');
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body stream.');

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') break;

          try {
            const parsed = JSON.parse(payload) as { text?: string; sources?: Array<{ url: string; title?: string }>; error?: string };
            if (parsed.error) {
              throw new Error(parsed.error);
            }
            if (parsed.text) {
              setMessages((prev) => {
                const updated = [...prev];
                if (updated[assistantIndex]) {
                  updated[assistantIndex] = {
                    ...updated[assistantIndex],
                    content: updated[assistantIndex].content + parsed.text,
                  };
                }
                return updated;
              });
            }
          } catch {
            // ignore partial JSON parse errors
          }
        }
      }

      setLoading(false);
      setMessages((prev) => {
        const updated = [...prev];
        if (updated[assistantIndex]) {
          updated[assistantIndex] = {
            ...updated[assistantIndex],
            isStreaming: false,
          };
        }
        return updated;
      });
    } catch (err) {
      setLoading(false);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      setMessages((prev) => {
        const updated = [...prev];
        if (updated[assistantIndex]) {
          updated[assistantIndex] = {
            ...updated[assistantIndex],
            content: isAbort 
              ? (updated[assistantIndex].content || 'Generation stopped.') 
              : (updated[assistantIndex].content || '⚠️ Connection error. Please try again.'),
            isStreaming: false,
          };
        }
        return updated;
      });
    }
  };

  const handleStop = () => {
    abortControllerRef.current?.abort();
    setLoading(false);
  };

  return (
    <>
      {/* Floating Dark Theme Chat Trigger Button with Professional School Crest Logo */}
      <div className="fixed bottom-6 right-6 z-50">
        <motion.button
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.94 }}
          aria-label={isOpen ? 'Close AI Assistant' : 'Open GHS Ranjolkheni AI Assistant'}
          className="relative group flex items-center justify-center w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-slate-950 text-white shadow-[0_20px_45px_-12px_rgba(15,23,42,0.7)] border-2 border-blue-500/80 cursor-pointer focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-500/50"
        >
          <div className="relative flex items-center justify-center w-full h-full rounded-full bg-gradient-to-tr from-slate-900 via-slate-950 to-blue-950">
            <AnimatePresence mode="wait" initial={false}>
              {isOpen ? (
                <motion.span
                  key="close"
                  initial={{ rotate: -90, opacity: 0 }}
                  animate={{ rotate: 0, opacity: 1 }}
                  exit={{ rotate: 90, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                >
                  <X className="w-6 h-6 sm:w-7 sm:h-7 text-blue-400" />
                </motion.span>
              ) : (
                <motion.span
                  key="chat"
                  initial={{ rotate: 90, opacity: 0 }}
                  animate={{ rotate: 0, opacity: 1 }}
                  exit={{ rotate: -90, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="relative flex items-center justify-center"
                >
                  <GraduationCap className="w-7 h-7 sm:w-8 sm:h-8 text-blue-400" />
                  <Sparkles className="absolute -top-1 -right-1 w-3.5 h-3.5 text-amber-400 animate-pulse" />
                </motion.span>
              )}
            </AnimatePresence>
          </div>

          {!isOpen && (
            <span className="absolute -top-1 -right-1 flex h-4 w-4">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-4 w-4 bg-blue-600 text-[10px] text-white font-bold items-center justify-center">
                AI
              </span>
            </span>
          )}
        </motion.button>
      </div>

      {/* Dark Theme Chat Window Modal / Popup */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.96 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="fixed bottom-24 right-4 sm:right-6 z-50 w-[92vw] sm:w-[420px] h-[560px] max-h-[82vh] bg-slate-950 text-slate-100 rounded-3xl shadow-2xl border border-slate-800 flex flex-col overflow-hidden"
          >
            {/* Professional Dark Header with School Crest Logo */}
            <div className="px-5 py-4 bg-gradient-to-r from-slate-900 via-slate-950 to-blue-950 text-white flex items-center justify-between shrink-0 border-b border-slate-800">
              <div className="flex items-center gap-3">
                <div className="relative w-11 h-11 rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400 shadow-inner">
                  <GraduationCap className="w-6 h-6" />
                  <Sparkles className="absolute -top-1 -right-1 w-3 h-3 text-amber-400" />
                </div>
                <div>
                  <h3 className="font-display text-base sm:text-lg font-semibold leading-tight text-white flex items-center gap-1.5">
                    <span>GHS Ranjolkheni AI</span>
                    <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  </h3>
                  <p className="text-[11px] text-slate-400 font-medium">
                    Official Multilingual School Assistant
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Close chat"
                className="w-9 h-9 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer border border-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Dark Message Thread */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-slate-950">
              {messages.map((m, idx) => (
                <div
                  key={idx}
                  className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[90%] text-xs sm:text-sm leading-relaxed whitespace-pre-wrap ${
                      m.role === 'user'
                        ? 'bg-blue-600 text-white px-4 py-3 rounded-2xl rounded-br-xs font-medium shadow-sm'
                        : 'text-slate-100 py-1 font-normal'
                    }`}
                  >
                    {m.content}
                    {m.isStreaming && (
                      <span className="inline-block w-2 h-2 rounded-full bg-blue-400 animate-pulse ml-1.5 align-middle shadow-[0_0_8px_rgba(96,165,250,0.8)]" />
                    )}
                  </div>
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>

            {/* Quick Suggestion Chips (Disappear when clicked/asked) */}
            {quickPrompts.length > 0 && (
              <div className="px-3 py-2 bg-slate-900 border-t border-slate-800 flex gap-1.5 overflow-x-auto hide-scrollbar shrink-0">
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => handleSend(prompt)}
                    disabled={loading}
                    className="px-3 py-1.5 rounded-full bg-slate-950 border border-slate-800 text-[11px] font-medium text-slate-300 hover:text-white hover:border-blue-500/50 hover:bg-slate-900 whitespace-nowrap transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            {/* Dark Input Bar with Unified Send/Stop Button */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (loading) {
                  handleStop();
                } else {
                  handleSend();
                }
              }}
              className="p-3 bg-slate-900 border-t border-slate-800 flex items-center gap-2 shrink-0"
            >
              <input
                type="text"
                placeholder="Ask in English, हिंदी, ಕನ್ನಡ, తెలుగు..."
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={loading}
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-800 bg-slate-950 text-xs sm:text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={!loading && !input.trim()}
                aria-label={loading ? 'Stop generation' : 'Send message'}
                className={`inline-flex items-center justify-center w-10 h-10 rounded-xl text-white transition-colors shrink-0 cursor-pointer shadow-sm ${
                  loading
                    ? 'bg-rose-600 hover:bg-rose-500 animate-pulse'
                    : 'bg-blue-600 hover:bg-blue-500 disabled:opacity-50'
                }`}
              >
                {loading ? <Square className="w-4 h-4 fill-current" /> : <Send className="w-4 h-4" />}
              </button>
            </form>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
