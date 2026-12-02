// functions/_utils/password.js
// 표준 두벌식 한글(완성형/호환 자모/NFD 자모) ➔ QWERTY 영문 키 변환 및 SHA-256 해시 유틸리티

const CHOSUNG = ['r','R','s','e','E','f','a','q','Q','t','T','d','w','W','c','z','x','v','g'];
const JUNGSUNG = ['k','o','i','O','j','p','u','P','h','hk','ho','hl','y','n','nj','np','nl','b','m','ml','l'];
const JONGSUNG = ['','r','R','rt','s','sw','sg','e','f','fr','fa','fq','ft','fx','fv','fg','a','q','qt','t','T','d','w','c','z','x','v','g'];

const SINGLE_JAMO_MAP = {
    'ㄱ':'r','ㄲ':'R','ㄳ':'rt','ㄴ':'s','ㄵ':'sw','ㄶ':'sg','ㄷ':'e','ㄸ':'E','ㄹ':'f',
    'ㄺ':'fr','ㄻ':'fa','ㄼ':'fq','ㄽ':'ft','ㄾ':'fx','ㄿ':'fv','ㅀ':'fg','ㅁ':'a','ㅂ':'q',
    'ㅃ':'Q','ㅄ':'qt','ㅅ':'t','ㅆ':'T','ㅇ':'d','ㅈ':'w','ㅉ':'W','ㅊ':'c','ㅋ':'z',
    'ㅌ':'x','ㅍ':'v','ㅎ':'g','ㅏ':'k','ㅐ':'o','ㅑ':'i','ㅒ':'O','ㅓ':'j','ㅔ':'p',
    'ㅕ':'u','ㅖ':'P','ㅗ':'h','ㅘ':'hk','ㅙ':'ho','ㅚ':'hl','ㅛ':'y','ㅜ':'n','ㅝ':'nj',
    'ㅞ':'np','ㅟ':'nl','ㅠ':'b','ㅡ':'m','ㅢ':'ml','ㅣ':'l'
};

export function convertKorToEngKey(text) {
    if (text === null || text === undefined) return '';
    const normalized = String(text).normalize('NFC');
    let result = '';

    for (let i = 0; i < normalized.length; i++) {
        const char = normalized[i];
        const code = char.charCodeAt(0);

        // 1. 완성형 한글 (가 ~ 힣: 0xAC00 ~ 0xD7A3)
        if (code >= 0xAC00 && code <= 0xD7A3) {
            const syllableIndex = code - 0xAC00;
            const cho = Math.floor(syllableIndex / 588);
            const jung = Math.floor((syllableIndex % 588) / 28);
            const jong = syllableIndex % 28;
            result += CHOSUNG[cho] + JUNGSUNG[jung] + JONGSUNG[jong];
        }
        // 2. 호환 자모 (ㄱ ~ ㅣ)
        else if (SINGLE_JAMO_MAP[char]) {
            result += SINGLE_JAMO_MAP[char];
        }
        // 3. 조합되지 않은 NFD 자모 (U+1100 ~ U+11FF)
        else if (code >= 0x1100 && code <= 0x1112) {
            result += CHOSUNG[code - 0x1100] || char;
        }
        else if (code >= 0x1161 && code <= 0x1175) {
            result += JUNGSUNG[code - 0x1161] || char;
        }
        else if (code >= 0x11A8 && code <= 0x11C2) {
            result += JONGSUNG[code - 0x11A8 + 1] || char;
        }
        // 4. 영문, 숫자, 특수문자 등은 그대로 유지
        else {
            result += char;
        }
    }

    return result;
}

export async function hashPassword(password) {
    const encoder = new TextEncoder();
    const data = encoder.encode(password);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}
