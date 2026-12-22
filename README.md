# 사진 EXIF·GPS 위치 정보 삭제기 (`exif-cleaner`)

사진에 숨은 EXIF·GPS 위치 정보를 **확인하고 무손실로 삭제**하는 100% 브라우저 로컬 처리 웹 도구입니다.
서버·백엔드·외부 라이브러리·CDN·분석 도구가 없습니다.

- 라이브: https://k5w97d6dgb-dot.github.io/exif-cleaner/
- 제작: 디지털 꿀팁 연구소 (Digital Tips Lab)

## 기능

- **JPEG · PNG · WebP** 이미지를 한 장씩 지원 (ZIP 묶기·일괄 처리는 다음 업데이트 예정)
- **아이폰 HEIC/HEIF 미지원 안내**: `.heic`·`.heif` 파일을 선택하면 일반 오류 대신 미지원 안내를 띄웁니다. 아이폰 설정 → 카메라 → 포맷 → 높은 호환성(JPEG)으로 변경해 JPEG로 저장한 뒤 다시 올려 주세요.
- **확인(파싱)**: 촬영 기기(제조사·모델·렌즈)·촬영 일시·소프트웨어·방향(Orientation)·노출 시간·조리개·ISO·초점 거리·플래시, GPS 위도/경도(십진수 + 도분초)·고도·GPS 시각·측지계, XMP·IPTC·JPEG 주석·PNG 텍스트 청크·PNG tIME
- **무손실 바이너리 제거**: 픽셀을 다시 인코딩하지 않고 메타데이터 청크만 정확히 제거해 원본 화질 유지
- **저장 전 자동 재검사**: 생성된 출력 바이트(`Uint8Array`)를 즉시 다시 파싱해 남은 EXIF 필드 수·남은 메타데이터 청크 수를 표시하고, 둘 다 **0건일 때만 “완전 삭제 확인”** 배지를 띄웁니다.
- **회전 보정 옵션(선택)**: JPEG Orientation이 2~8이면 메타데이터만 지울 때 회전 정보가 빠진다는 안내를 띄우고, 원할 때만 캔버스로 방향을 보정해 저장(재인코딩 · JPEG 품질 0.92)할 수 있습니다.
- **스크린샷 안내**: “스크린샷 이미지에는 원래 EXIF나 위치 정보가 거의 들어 있지 않습니다.” 문구를 화면과 FAQ에 포함
- 라이트/다크 자동(`prefers-color-scheme`) + 수동 전환, 반응형, 키보드 접근

## 형식별 파싱·제거 항목

| 형식 | 확인하는 메타데이터 | 제거하는 바이트 | 갱신하는 값 |
| --- | --- | --- | --- |
| JPEG | APP1 Exif(TIFF IFD0 · ExifIFD · GPS IFD), APP1 XMP(확장 XMP 포함), APP13 IPTC(Photoshop 8BIM 0x0404), COM 주석 | APP1 Exif, APP1 XMP·확장 XMP, APP13, COM | — (SOI·APP0·양자화표·허프만표·SOS·엔트로피 데이터는 그대로) |
| PNG | `eXIf`(TIFF/EXIF), `tEXt`, `iTXt`, `zTXt`, `tIME` | `eXIf`, `tEXt`, `iTXt`, `zTXt`, `tIME` 청크 | — (IHDR·IDAT·IEND 등 나머지 청크는 원본 바이트 그대로) |
| WebP | `EXIF`(TIFF/EXIF), `XMP ` | `EXIF`, `XMP ` 청크 | RIFF 파일 크기(전체 − 8), `VP8X` 플래그의 EXIF(0x08)·XMP(0x04) 비트 해제 |

- TIFF는 리틀 엔디언(`II`)·빅 엔디언(`MM`) 모두 지원하고, 일부 인코더가 쓰는 SHORT 쌍 `[분자, 분모]` 표기도 처리합니다.
- PNG `eXIf`·WebP `EXIF` 앞에 붙는 `Exif\0\0` 접두사도 인식합니다.
- `zTXt`·압축 `iTXt` 본문은 브라우저의 `DecompressionStream('deflate')`로 풀어 보여 주고, 지원하지 않는 브라우저에서는 압축 상태로 표시합니다.

## 재검사 기준

1. `removeMetadata(bytes)` 가 출력 바이트를 만듭니다.
2. 같은 바이트를 `recheckImage(bytes)` 가 처음부터 다시 파싱합니다.
3. `metadataCount === 0 && exifFieldCount === 0` 일 때만 “완전 삭제 확인” 배지와 저장 버튼이 활성화됩니다. 1건이라도 남으면 저장을 막고 남은 항목을 표시합니다.
4. 이 확인은 이 도구가 읽는 항목(EXIF·XMP·IPTC·COM·PNG 텍스트/tIME·WebP EXIF/XMP) 기준이며, 파서가 다루지 않는 앱 고유 데이터는 검사하지 않습니다.
5. **포맷 필수 헤더는 유지**: JPEG APP0(JFIF)·DQT·DHT·SOF·SOS·엔트로피 데이터, PNG IHDR·IDAT·IEND, WebP RIFF·VP8/VP8L·VP8X 같은 포맷 필수 헤더와 이미지 데이터는 지우지 않습니다. “남은 메타데이터 0건”은 포맷 헤더까지 사라졌다는 뜻이 아닙니다.

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 페이지 본문·SEO 메타·JSON-LD(WebApplication + FAQPage, 화면 FAQ와 동일 문구) |
| `style.css` | 디자인 시스템, 라이트/다크 자동, 반응형 |
| `calc.js` | `ExifCore` — 순수 바이너리 파싱·제거·재검사 로직 (DOM 의존 0) |
| `app.js` | 화면(DOM) 코드 — `calc.js` 를 불러 씀 |
| `tests/exif-cleaner.test.mjs` | `node --test` 테스트 (JPEG·PNG·WebP 생성 → 파싱 → 제거 → 재검사) |
| `tests/verify_pil.py` | Pillow로 만든 실제 사진으로 디코딩·무손실·재검사 0건 교차 검증 |
| `tools/make_og.py` | 공유 이미지(1200×630) 생성 |
| `og-image.png` | 공유 미리보기 이미지 |
| `robots.txt` / `sitemap.xml` | 검색 엔진용 |
| `README.md` | 이 문서 |

## 테스트

외부 의존성 없이 Node 내장 테스트 러너로 순수 로직을 검증합니다.

```bash
cd projects/exif-cleaner
node --test tests/*.test.mjs      # Node 22 기준 (11개 테스트)
python3 tests/verify_pil.py       # Pillow 실제 이미지 교차 검증 (선택)
```

- 픽스처는 Pillow로 만든 32×24 실물 JPEG·PNG·WebP를 base64로 내장하고, 그 위에 EXIF(TIFF IFD0·ExifIFD·GPS IFD)·XMP·IPTC·COM·PNG eXIf/tEXt/iTXt/zTXt/tIME·WebP EXIF/XMP 청크를 테스트에서 붙입니다.
- 제거 결과가 메타데이터 없는 원본 바이트와 **완전히 같은지**로 픽셀이 1바이트도 바뀌지 않았음을 확인하고, WebP는 RIFF 크기와 VP8X 플래그 비트(ICC·Alpha 비트는 유지)까지 대조합니다.
- 재검사 0건, 남은 항목이 있을 때 `clean=false`, 방향 라벨·GPS 좌표 변환, 손상/비지원 파일 오류 처리, HEIC/HEIF 미지원 안내 문구도 확인합니다.

## 개인정보

이 도구는 입력 파일을 서버로 보내지 않고, 쿠키·localStorage·분석 태그를 쓰지 않습니다.
저장소·페이지·커밋 어디에도 개인 식별 정보를 넣지 않았습니다.
