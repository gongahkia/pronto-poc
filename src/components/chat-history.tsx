"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function ChatHistory({ children, lastMessageId }: { children: ReactNode; lastMessageId?: string }) {
  const container = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);

  useEffect(() => {
    if (container.current && followLatest.current) {
      container.current.scrollTop = container.current.scrollHeight;
    }
  }, [lastMessageId]);

  return <div ref={container} className="max-h-[60dvh] min-h-[12rem] overflow-y-auto p-4 sm:max-h-[36rem] sm:min-h-[28rem] sm:p-5"
    onScroll={event => {
      const element = event.currentTarget;
      followLatest.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    }}>
    {children}
  </div>;
}
