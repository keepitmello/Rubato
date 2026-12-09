// Intent records shared by the intent and CLI tests.

export function record(id, status, body, { revision = 1, supersededBy = null } = {}) {
  const closed = ['fulfilled', 'abandoned', 'superseded'].includes(status);
  const meta = {
    schema: 1, id, status, revision, source: 'user request', revision_source: null,
    created: '2026-09-20T00:00:00.000Z', updated: '2026-10-03T16:04:44.615Z',
    approval: status === 'draft' ? null : 'user ok', approved_sha256: null,
    closure_evidence: closed ? 'commit abc' : null, superseded_by: supersededBy,
  };
  return `---\n${Object.entries(meta).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n\n${body}`;
}

export const CACHE_BODY = `# Intent: Rubato 엔진을 stock pi 0.86.1로 올린다

## Problem

핀이 0.85.1에 멈춰 있고 업스트림은 0.86.1이다. 패치 전체가 무효가 된다.

## Constraints

- **Rubato는 98~99% 프롬프트 캐시 히트를 지향한다.** 캐시 가능한 프리픽스를 턴마다 흔드는 변경은 하지 않는다.
- [링크로 시작하는 줄](https://example.invalid) 도 블록 안에서는 들여쓴다. 출처: 사용자.

## Open questions

0.86.0 의 Breaking Changes 중 우리 feature 가 실제로 의존하는 것은 조사하면서 판정한다.
`;
