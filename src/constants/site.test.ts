import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_URL, normalizeSiteUrl } from './site';

describe('normalizeSiteUrl', () => {
  it('값이 없으면 기본 주소를 사용한다', () => {
    expect(normalizeSiteUrl(undefined)).toBe(DEFAULT_SITE_URL);
    expect(normalizeSiteUrl('  ')).toBe(DEFAULT_SITE_URL);
  });

  it('끝 슬래시와 경로를 제거한다', () => {
    expect(normalizeSiteUrl('https://example.com/')).toBe('https://example.com');
    expect(normalizeSiteUrl('https://example.com/memo')).toBe('https://example.com');
  });

  it('프로토콜이 없으면 https를 붙인다', () => {
    expect(normalizeSiteUrl('example.com')).toBe('https://example.com');
  });

  it('로컬 주소의 http와 포트를 유지한다', () => {
    expect(normalizeSiteUrl('http://localhost:3000')).toBe('http://localhost:3000');
  });

  it('잘못된 값이면 기본 주소를 사용한다', () => {
    expect(normalizeSiteUrl('https://')).toBe(DEFAULT_SITE_URL);
  });
});
