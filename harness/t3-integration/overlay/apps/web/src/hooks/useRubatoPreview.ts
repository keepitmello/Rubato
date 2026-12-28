import { useEffect, useRef, useState } from "react";

/** Reserve the same box while the sandbox is outside the reading area. */
export function useRubatoPreview<T extends HTMLElement>() {
  const anchor = useRef<T>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!anchor.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries.at(-1);
      if (last) setNear(last.isIntersecting);
    }, { rootMargin: "1200px 0px" });
    observer.observe(anchor.current);
    return () => observer.disconnect();
  }, []);
  return { anchor, near };
}
