# Railway 배포 시 서비스 변수 RAILWAY_DOCKERFILE_PATH=socket-server/Dockerfile 설정 필요
# (미설정 시 루트의 Next.js용 Dockerfile로 빌드되어 실패)

# 1. Base Image
# 가볍고 안정적인 Node.js 20 Alpine 버전을 기반 이미지로 사용합니다.
FROM node:20-alpine AS base

# 2. Set Working Directory
# 컨테이너 내 작업 디렉토리를 설정합니다.
WORKDIR /app

# 3. Install Dependencies
# 루트 디렉토리의 package.json을 사용하여 종속성을 설치합니다.
RUN npm install -g pnpm
COPY package.json pnpm-lock.yaml* ./
COPY prisma ./prisma/
RUN pnpm install --frozen-lockfile --prod --ignore-scripts
RUN pnpm prisma generate

# 4. Copy Application Code
# socket-server 디렉토리의 소스 코드를 컨테이너에 복사합니다.
# (package.json의 start:socket 스크립트와 동일하게 /app에서 실행)
COPY socket-server/ ./socket-server/

# production이 아니면 ALLOWED_ORIGINS 대신 localhost만 허용됨 (app.js 참고)
ENV NODE_ENV=production

# 5. Expose Port
# Socket.IO 서버가 사용할 포트를 명시적으로 알립니다. (일반적으로 4000 사용)
EXPOSE 4000

# 6. Start Command
# 컨테이너가 시작될 때 실행할 명령어를 정의합니다.
CMD ["node", "socket-server/app.js"]
