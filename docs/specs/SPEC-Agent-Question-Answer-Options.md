# SPEC: Jawaban Pertanyaan AI Agent (Opsi AI + Jawaban Custom)

**Status:** Implemented  
**Target:** `electron/agent/AgentHost.ts`, `electron/agent/questionForms.ts`, `editor/agent/QuestionCard.tsx`, `editor/agent/questionAnswers.ts`, `editor/agent/agentStore.ts`, `editor/panels/AgentPanel.tsx`, `electron/main.ts`, `electron/preload.ts`, `shared/agentTypes.ts`, `shared/ipcChannels.ts`

---

## 1. Masalah

Saat AI agent OpenCode memakai tool `question`, turn berhenti menunggu jawaban pengguna. Di OpenCode v2 pertanyaan dikirim sebagai event `form.created` dengan `metadata.kind: "question"`. Linden Engine sebelumnya hanya menangani `permission.asked`, sehingga:

- pertanyaan tidak pernah ditampilkan di panel Agent;
- pengguna tidak bisa memilih opsi yang dibuat agent;
- pengguna tidak bisa mengetik jawaban sendiri;
- turn menggantung sampai dibatalkan.

## 2. Perbaikan

1. **AgentHost** mengenali `form.created` untuk form pertanyaan, memetakan field `q0..qn` menjadi pertanyaan (header, teks, opsi, `multiple`, `custom`), lalu mengirim event `question_requested` ke renderer. Form jenis lain (mis. MCP elicitation) tetap diabaikan.
2. **QuestionCard** menampilkan opsi dari agent sebagai radio/checkbox plus input **jawaban custom**. Tombol **Kirim jawaban** mengirim jawaban akhir; tombol **Serahkan ke AI** membatalkan form dengan pesan agar agent melanjutkan dengan pilihannya sendiri.
3. **AgentStore** menyimpan antrean `questionQueue` (bahkan saat Auto Approve aktif, karena pertanyaan tetap butuh pengguna) dan membersihkannya saat `question_resolved`, turn selesai, atau agent dihentikan.
4. **Jawaban** dikirim lewat API OpenCode `client.session.form.reply` (bukan permission), atau `form.cancel` untuk "Serahkan ke AI". Form yang sudah selesai tidak menahan kartu di panel.
5. **IPC** baru: `agent:question:reply` dan `agent:question:cancel`.

## 3. Pemetaan Form OpenCode

| Form | Linden |
| --- | --- |
| `form.id`, `form.sessionID` | `AgentQuestionRequest.id`, `.sessionId` |
| `form.metadata.kind === "question"` | filter form pertanyaan |
| field `qN` (`type: "string"` / `"multiselect"`) | `AgentQuestion` (`multiple`) |
| `field.title` | `header` |
| `field.description` | `question` |
| `field.options[].value/label/description` | `AgentQuestionOption` |
| `field.custom` | izin input jawaban custom |
| field `qN` | key jawaban di `form.reply({ answer })` |

## 4. Pengujian

- `tests/agent/question.test.ts`: pemetaan form, fallback teks pertanyaan, filter jenis form, routing event untuk session yang dipantau, `form.reply`/`form.cancel`, antrean store, dan logika jawaban tunggal/ganda/custom.
- `npm run type-check`, `npx tsc -p tsconfig.electron.json --noEmit`, `npx vitest run tests/agent`, serta test IPC/editor.
