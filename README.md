# 🌱 ThinkWise 스타일 텃밭관리 마인드맵

ThinkWise 마인드맵 구조와 수평 타임라인, 글상자 스타일 편집, 첨부파일 및 캡처 이미지 붙여넣기, 협업 초대 기능을 지원하는 웹 기반 마인드맵 앱입니다.

---

## 1. 로컬 PC에서 실행하기 (`uv` 사용)

```powershell
uv sync
uv run python run.py
```

실행 후 콘솔에 출력되는 주소(기본 `http://localhost:8010`)로 브라우저에서 접속하세요.

---

## 2. GitHub에 저장 및 업그레이드 관리

### 최초 업로드
1. GitHub에서 새 빈 저장소(예: `gardening-mindmap`)를 생성합니다.
2. 프로젝트 폴더에서 아래 명령으로 첫 커밋 후 원격 저장소에 올립니다:
   ```powershell
   git config user.name "내 이름"
   git config user.email "내이메일@example.com"
   git add .
   git commit -m "feat: ThinkWise 스타일 텃밭관리 마인드맵 초기 버전"
   git remote add origin https://github.com/<내계정>/<저장소이름>.git
   git push -u origin main
   ```

### 이후 기능 업그레이드 및 자동 재배포
코드를 수정한 뒤 커밋 & 푸시하면, Vercel과 연동된 경우 **자동으로 새 버전이 빌드·배포**됩니다.
```powershell
git add .
git commit -m "feat: 기능 업그레이드 내용"
git push
```

---

## 3. Vercel(버셀)에서 배포하기

이 프로젝트에는 Vercel Python 서버리스 함수 진입점(`api/index.py`)과 라우팅 설정(`vercel.json`)이 포함되어 있습니다.

1. [Vercel 대시보드](https://vercel.com)에 로그인하고 **Add New... → Project**를 클릭합니다.
2. 위에서 만든 **GitHub 저장소**를 선택(Import)합니다.
3. 별도 프레임워크 설정 없이 **Deploy**를 클릭하면 `pyproject.toml`과 `vercel.json`을 인식해 자동 배포됩니다.

---

## 4. Vercel 서버리스 환경 참고 사항 및 백업/복원

- **데이터 저장 위치**: Vercel 서버리스 환경(`VERCEL` 환경변수 감지)에서는 쓰기 가능한 임시 디렉터리(`/tmp/gardening_mindmap_data`)에 SQLite DB가 생성됩니다. 서버리스 인스턴스가 재시작(콜드 스타트)되면 임시 저장소가 초기화될 수 있습니다.
- **영구 보관 팁 (💾 백업 / 📂 불러오기)**:
  - 상단 툴바의 **`💾 백업`** 버튼을 누르면 현재 마인드맵(모든 글상자·계층 구조·스타일)을 `.json` 파일로 내 PC에 안전하게 저장할 수 있습니다.
  - 필요할 때 **`📂 불러오기`** 버튼으로 백업해 둔 `.json` 파일을 선택하면 즉시 새 마인드맵으로 복원됩니다.
- **실시간 동기화**: 로컬 PC에서는 WebSocket으로 즉시 동기화되며, Vercel 서버리스 환경에서는 WebSocket 대신 **10초 주기 HTTP 동기화 폴백**으로 동작합니다.
- **엑셀/파워포인트 직접 실행**: 로컬 PC에서 실행할 때만 Windows 기본 프로그램(`os.startfile`)으로 열리며, 웹 배포(Vercel) 접속 시에는 안전한 파일 다운로드 폴백으로 동작합니다.
