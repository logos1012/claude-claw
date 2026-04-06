# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 작업 전 필수 절차
IMPORTANT: 작업 시작 전 반드시 docs/memory/ 디렉토리의 모든 .md 파일을 읽어라.

## 응답 형식
- Slack 호환 마크다운 사용 (*bold*, `code`, ```code block```)
- Slack은 ## 헤더와 [text](url) 링크를 지원하지 않음. *bold*로 강조하고, URL은 그대로 노출
- 응답은 간결하게 (40,000자 제한)
- 도구 사용 시 무엇을 하는지 간략히 설명

## 작업 후 절차
새로 배운 중요한 정보는 docs/memory/ 의 해당 파일에 기록하여
다음 세션에서도 맥락이 유지되도록 할 것

## Commands
- `npm start` — 봇 실행
- `npm run dev` — 파일 변경 시 자동 재시작

## Architecture
- src/app.js — Bolt 진입점 (Socket Mode)
- src/slack-handler.js — 메시지 핸들링, 디바운스, 동시성 제어
- src/claude-runner.js — Claude CLI spawn, NDJSON 스트림 파싱
- src/draft-stream.js — 스로틀된 Slack 메시지 업데이트
- src/session-store.js — 채널 ID → UUID 세션 매핑
