# 🌐 웹 프록시 사이트

주소를 입력하면 서버가 대신 그 사이트를 불러와 보여 주는 간단한 웹 프록시예요.
Node.js 18 이상의 내장 기능만 써서 **설치할 패키지가 없어요.**

## 내 컴퓨터에서 실행하기

```bash
npm start
```

브라우저에서 http://localhost:3000 을 열면 돼요.

## Render에 무료로 배포하기 (GitHub 연동)

1. 이 폴더를 GitHub 저장소에 올려요.
2. https://render.com 에 GitHub 계정으로 가입해요.
3. **New → Blueprint**를 누르고 이 저장소를 선택해요. (`render.yaml`이 설정을 자동으로 채워 줘요.)
   - Blueprint 대신 **New → Web Service**를 써도 돼요. 그때는 Build Command에 `npm install`, Start Command에 `npm start`를 넣고 Free 플랜을 골라요.
4. 몇 분 뒤 `https://proxy-site-xxxx.onrender.com` 같은 주소가 생겨요.

이후에는 GitHub에 push할 때마다 자동으로 다시 배포돼요.

> 무료 플랜은 15분 동안 접속이 없으면 서버가 잠들어서, 다음 첫 접속에 30초~1분 정도 걸려요.

## 사용법

- 첫 화면에 `wikipedia.org` 같은 주소를 입력하면 프록시를 거쳐 열려요.
- 주소가 아닌 단어를 입력하면 DuckDuckGo 검색으로 연결돼요.
- 직접 주소로 들어가도 돼요: `/proxy/https://example.com`
- 프록시로 연 페이지 맨 위에 주소창이 붙어 있어요.

## 동작 방식

- `/proxy/<주소>`로 요청이 오면 서버가 그 주소를 대신 받아 와요.
- HTML과 CSS 안의 링크, 이미지, 스크립트 주소를 `/proxy/...` 형태로 바꿔서, 링크를 눌러도 계속 프록시를 거치게 해요.
- 리다이렉트 주소도 프록시 주소로 바꿔요.
- 스크립트가 `/api/...`처럼 루트 경로로 요청하면, Referer를 보고 원래 사이트로 보내 줘요.
- 보안을 위해 `localhost`, `192.168.x.x` 같은 내부망 주소에는 접속하지 않아요.

## 한계

- **쿠키와 로그인은 지원하지 않아요.** 로그인이 필요한 사이트는 잘 안 돼요. 보안상 개인정보도 입력하지 마세요.
- JavaScript가 많은 사이트(YouTube, Instagram 등)는 일부가 깨질 수 있어요.
- WebSocket은 지원하지 않아요.

## 파일 구성

| 파일 | 설명 |
|---|---|
| `server.js` | 프록시 서버 본체 |
| `public/index.html` | 첫 화면 (주소 입력창) |
| `render.yaml` | Render 배포 설정 |
| `package.json` | 실행 명령 등 프로젝트 정보 |
