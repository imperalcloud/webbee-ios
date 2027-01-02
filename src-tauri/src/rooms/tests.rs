// Unit tests for Webbee Mobile rooms domain modules.
use super::*;
use serde_json::{json, Value};
use std::time::Duration;

use crate::gateway::{http_client, resolve_gateway_url, send_authed_raw};
use super::models::parse_conversation;
use super::sse::resolve_channel_b_event_name;

    #[test]
    fn test_group_conversations_into_rooms() {
        let convs = vec![
            ConversationSummary {
                id: "c1".into(),
                title: "Webbee Desktop".into(),
                room_id: Some("r_eng".into()),
                room_name: Some("Engineering".into()),
                surface: Some("panel".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(12),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c2".into(),
                title: "CLI Session".into(),
                room_id: None,
                room_name: None,
                surface: Some("terminal".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(4),
                unread: Some(true),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c3".into(),
                title: "Desktop Chat".into(),
                room_id: None,
                room_name: None,
                surface: Some("desktop".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(2),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c4".into(),
                title: "iPhone Chat".into(),
                room_id: None,
                room_name: None,
                surface: Some("ios-phone".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(3),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c5".into(),
                title: "Nightly Cron".into(),
                room_id: None,
                room_name: None,
                surface: Some("background".into()),
                kind: Some("automation".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(1),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "c6".into(),
                title: "Android Chat".into(),
                room_id: None,
                room_name: None,
                surface: Some("android-phone".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(2),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
            ConversationSummary {
                id: "mcp-user-a1b2".into(),
                title: "MCP Worker".into(),
                room_id: None,
                room_name: None,
                surface: Some("mcp".into()),
                kind: Some("mcp".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(5),
                unread: Some(false),
                preview: None,
                pinned: None,
                archived: None,
                project_id: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                direction: None,
                via: None,
                share_id: None,
                shared: None,
                access: None,
            },
        ];
        let rooms = group_conversations_into_rooms(convs);
        assert_eq!(rooms.len(), 7);
        assert!(rooms.iter().any(|r| r.name == "Engineering" && r.kind == "room" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Terminal" && r.kind == "terminal" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Desktop" && r.kind == "desktop" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.id == "channel:ios" && r.name == "iOS" && r.kind == "ios" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.id == "channel:mobile" && r.name == "Android" && r.kind == "mobile" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.id == "room_agents" && r.name == "Agents" && r.kind == "agents" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Automations" && r.kind == "automation" && r.conversation_count == 1));

        // Verify parse_conversation falls back from JSON null `surface` to `primary_surface`
        let parsed = parse_conversation(&json!({
            "id": "conv_ios",
            "title": "Mobile Thread",
            "surface": null,
            "primary_surface": "ios-phone",
            "kind": "chat"
        }))
        .expect("should parse conversation with null surface");
        assert_eq!(parsed.surface.as_deref(), Some("ios-phone"));
        assert_eq!(parsed.kind.as_deref(), Some("chat"));
    }

    #[test]
    fn test_resolve_voice_speak_urls_routes_live_with_fallback() {
        let (primary, fb) = resolve_voice_speak_urls("https://auth.imperal.io/", Some("live"));
        assert_eq!(primary, "https://auth.imperal.io/v1/voice/speak/live");
        assert_eq!(fb.as_deref(), Some("https://auth.imperal.io/v1/voice/speak"));

        let (std_url, std_fb) = resolve_voice_speak_urls("https://auth.imperal.io", Some("standard"));
        assert_eq!(std_url, "https://auth.imperal.io/v1/voice/speak");
        assert_eq!(std_fb, None);

        let (def_url, def_fb) = resolve_voice_speak_urls("https://auth.imperal.io", None);
        assert_eq!(def_url, "https://auth.imperal.io/v1/voice/speak");
        assert_eq!(def_fb, None);
    }

    #[test]
    fn test_validate_safe_id_and_chat_payload() {
        assert!(validate_safe_id("conv_abc-123", "conversation_id").is_ok());
        assert!(validate_safe_id("", "conversation_id").is_err());
        assert!(validate_safe_id("../etc/passwd", "conversation_id").is_err());
        assert!(validate_safe_id("abc?x=1", "conversation_id").is_err());

        let create_payload = build_desktop_create_conversation_payload("Desktop Room");
        let create_obj = create_payload
            .as_object()
            .expect("create conversation payload must be JSON object");
        let mut create_keys: Vec<&str> = create_obj.keys().map(|k| k.as_str()).collect();
        create_keys.sort();
        assert_eq!(create_keys, vec!["primary_surface", "title"]);
        assert_eq!(
            create_obj.get("primary_surface").and_then(|v| v.as_str()),
            Some("desktop")
        );
        assert_eq!(
            create_obj.get("title").and_then(|v| v.as_str()),
            Some("Desktop Room")
        );

        let payload = build_desktop_chat_send_payload(
            "Привет",
            Some("conv_42"),
            None,
            None,
        );
        assert_eq!(payload.get("surface").and_then(|v| v.as_str()), Some("desktop"));
        assert_eq!(
            payload.get("conversation_id").and_then(|v| v.as_str()),
            Some("conv_42")
        );
        assert_eq!(payload.get("text").and_then(|v| v.as_str()), Some("Привет"));

        assert!(is_valid_sse_after("0-0"));
        assert!(is_valid_sse_after("1764556000123-0"));
        assert!(!is_valid_sse_after(""));
        assert!(!is_valid_sse_after("abc-0"));
        assert!(!is_valid_sse_after("0-0-1"));
    }

    /// Live integration check against production gateway for the three desktop contracts:
    /// (1) POST /v1/conversations with strictly {title, primary_surface: "desktop"} does not shift active panel conversation_id;
    /// (2) POST /v1/chat/send with surface="desktop" & conversation_id + GET /v1/chat/turn/{id}/stream?after=0-0 (timings, event sequence, verbatim done data.content, self-closing EOF);
    /// (3) Extra field on POST /v1/conversations -> 422; nonexistent conversation_id on POST /v1/chat/send -> 404;
    /// Cleanup: deletes the test conversation afterwards.
    /// Run via: cargo test --manifest-path src-tauri/Cargo.toml live_desktop_chat_smoke_check -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn live_desktop_chat_smoke_check() {
        let extract_cid = |val: &Value| -> Option<String> {
            val.get("conversation_id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| {
                    val.get("messages")
                        .and_then(|m| m.as_array())
                        .and_then(|a| a.last())
                        .and_then(|m| m.get("conversation_id"))
                        .and_then(|v| v.as_str())
                        .map(String::from)
                })
        };

        // (1) Before creating desktop conversation: read active panel conversation_id
        let before = chat_get_messages(Some(1), None)
            .await
            .expect("GET /v1/chat/messages before failed");
        let before_cid = extract_cid(&before);
        println!("CHECK_1_BEFORE_ACTIVE_CID={:?}", before_cid);

        let (create_status, conv) = create_conversation_with_status(
            "Desktop Surface Live Check".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/conversations failed");
        println!("CHECK_1_CREATE_STATUS={} CONV_ID={}", create_status, conv.id);

        let after_create = chat_get_messages(Some(1), None)
            .await
            .expect("GET /v1/chat/messages after create failed");
        let after_create_cid = extract_cid(&after_create);
        println!(
            "CHECK_1_AFTER_CREATE_ACTIVE_CID={:?} UNCHANGED={}",
            after_create_cid,
            before_cid == after_create_cid
        );

        // (2) Send turn into the created desktop conversation and stream via /stream
        let t0 = std::time::Instant::now();
        let send_res = chat_send_message(
            "где я сейчас с тобой разговариваю?".to_string(),
            Some(conv.id.clone()),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/chat/send failed");
        println!(
            "CHECK_2_SEND_STATUS={} OK={} SURFACE={:?} MSG_ID={:?} ASSISTANT_MSG_ID={:?} WF_ID={:?} ERR={:?}",
            send_res.status,
            send_res.ok,
            send_res.surface,
            send_res.message_id,
            send_res.assistant_message_id,
            send_res.workflow_id,
            send_res.error
        );

        let gw = resolve_gateway_url(None).await;

        let sse_report = if let Some(assistant_id) = send_res.assistant_message_id.clone() {
            tokio::time::timeout(
                Duration::from_secs(120),
                consume_chat_turn_sse(&gw, &assistant_id, Some("0-0"), |_| {}),
            )
            .await
            .expect("SSE stream timed out before self-closing")
            .expect("SSE stream failed")
        } else {
            let _ = delete_conversation(conv.id.clone(), None).await;
            panic!("send failed or missing assistant_message_id: {:?}", send_res.error);
        };

        let total_s = t0.elapsed().as_secs_f64();
        let event_types: Vec<String> = sse_report.frames.iter().map(|f| f.event.clone()).collect();
        let done_content: Option<String> = sse_report
            .frames
            .iter()
            .find(|f| f.event == "done")
            .and_then(|f| f.data.get("content"))
            .and_then(|v| v.as_str())
            .map(String::from);

        let mut keys_by_type: std::collections::BTreeMap<String, Vec<String>> =
            std::collections::BTreeMap::new();
        for f in &sse_report.frames {
            if let Some(obj) = f.data.as_object() {
                let mut keys: Vec<String> = obj.keys().cloned().collect();
                keys.sort();
                keys_by_type.entry(f.event.clone()).or_insert(keys);
            }
        }
        println!(
            "CHECK_2_SSE_STATUS={} CLOSED_BY_EOF={} REOPENED={} LAST_ID={} FIRST_STATUS_MS={:?} FIRST_TOKEN_MS={:?} TOTAL_S={:.2}",
            sse_report.status,
            sse_report.closed_by_eof,
            sse_report.reopened_count,
            sse_report.last_id,
            sse_report.first_status_ms,
            sse_report.first_token_ms,
            total_s
        );
        println!("CHECK_2_SSE_EVENT_SEQUENCE={:?}", event_types);
        println!("CHECK_2_SSE_DATA_KEYS_BY_TYPE={:?}", keys_by_type);
        println!(
            "CHECK_2_DONE_DATA_CONTENT_BEGIN\n{}\nCHECK_2_DONE_DATA_CONTENT_END",
            done_content.as_deref().unwrap_or("<missing>")
        );

        let after_send = chat_get_messages(Some(5), None)
            .await
            .expect("GET /v1/chat/messages after send failed");
        let after_send_cid = extract_cid(&after_send);
        let leaked = after_send
            .to_string()
            .contains("где я сейчас с тобой разговариваю?");
        println!(
            "CHECK_2_AFTER_SEND_ACTIVE_CID={:?} UNCHANGED={} LEAKED_IN_PANEL={}",
            after_send_cid,
            before_cid == after_send_cid,
            leaked
        );

        // (2b) Send a second turn in a fresh desktop conversation and poll /live with string cursor
        let live_conv = create_conversation(
            "Desktop Gateway /live Cursor Check".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/conversations for /live check failed");
        let live_send_res = chat_send_message(
            "Проверь коротко: где я сейчас с тобой разговариваю и какие ещё поверхности у нас общие?".to_string(),
            Some(live_conv.id.clone()),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/chat/send for /live check failed");
        let live_asst_id = match live_send_res.assistant_message_id.clone() {
            Some(id) => id,
            None => {
                let _ = delete_conversation(live_conv.id.clone(), None).await;
                let _ = delete_conversation(conv.id.clone(), None).await;
                panic!(
                    "/live check send failed or missing assistant_message_id: {:?}",
                    live_send_res.error
                );
            }
        };
        let mut live_cursor = "0-0".to_string();
        let mut live_done = false;
        let mut live_polls: u32 = 0;
        let mut live_cursors_seen: Vec<String> = Vec::new();
        let mut live_deltas: Vec<String> = Vec::new();
        let mut live_final_text = String::new();
        for i in 1..=120 {
            let poll = chat_poll_turn_live(
                live_asst_id.clone(),
                Some(live_cursor.clone()),
                None,
            )
            .await
            .expect("GET /v1/chat/turn/{id}/live failed");
            live_polls = i;
            let next_cursor = poll
                .get("cursor")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let delta = poll
                .get("delta")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let done = poll.get("done").and_then(|v| v.as_bool()).unwrap_or(false);
            let cursor_changed = !next_cursor.is_empty()
                && is_valid_sse_after(&next_cursor)
                && live_cursors_seen.last().map(|s| s.as_str()) != Some(next_cursor.as_str());
            if cursor_changed || done || !delta.is_empty() {
                println!("CHECK_2B_LIVE_POLL i={} {}", i, poll);
            }
            if !next_cursor.is_empty() && is_valid_sse_after(&next_cursor) {
                if live_cursors_seen.last().map(|s| s.as_str()) != Some(next_cursor.as_str()) {
                    live_cursors_seen.push(next_cursor.clone());
                }
                live_cursor = next_cursor;
            }
            if !delta.is_empty() {
                live_deltas.push(delta);
            }
            if let Some(txt) = poll
                .get("text")
                .or_else(|| poll.get("content"))
                .and_then(|v| v.as_str())
            {
                if !txt.is_empty() {
                    live_final_text = txt.to_string();
                }
            }
            if done {
                live_done = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        if live_final_text.is_empty() {
            if let Ok(msgs) =
                get_conversation_messages(live_conv.id.clone(), None, Some(20), None, None, None).await
            {
                if let Some(asst_msg) = msgs
                    .iter()
                    .rev()
                    .find(|m| m.role == "assistant" && !m.content.trim().is_empty())
                {
                    live_final_text = asst_msg.content.clone();
                }
            }
        }
        let live_delete_res = delete_conversation(live_conv.id.clone(), None).await;
        println!(
            "CLEANUP_LIVE_CONV_ID={} RESULT={:?}",
            live_conv.id, live_delete_res
        );
        let live_accumulated = live_deltas.concat();
        let mut repeated_nonempty_deltas = 0usize;
        for pair in live_deltas.windows(2) {
            if pair[0] == pair[1] && pair[0].len() >= 4 {
                repeated_nonempty_deltas += 1;
            }
        }
        println!(
            "CHECK_2B_LIVE_ASST_ID={} POLLS={} DONE={} CURSORS_COUNT={} REPEATED_DELTAS={} LAST_CURSOR={}",
            live_asst_id,
            live_polls,
            live_done,
            live_cursors_seen.len(),
            repeated_nonempty_deltas,
            live_cursor
        );
        println!("CHECK_2B_LIVE_CURSORS={:?}", live_cursors_seen);
        println!(
            "CHECK_2B_LIVE_ACCUMULATED_BEGIN\n{}\nCHECK_2B_LIVE_ACCUMULATED_END",
            live_accumulated
        );
        println!(
            "CHECK_2B_LIVE_FINAL_TEXT_BEGIN\n{}\nCHECK_2B_LIVE_FINAL_TEXT_END",
            live_final_text
        );

        // (3a) Extra field on POST /v1/conversations -> 422
        let extra_field_resp = send_authed_raw(&gw, || {
            let client = http_client()?;
            Ok(client
                .post(format!("{}/v1/conversations", gw))
                .json(&json!({
                    "title": "Desktop Extra Field Check",
                    "primary_surface": "desktop",
                    "surface": "desktop"
                })))
        })
        .await
        .expect("POST /v1/conversations extra-field request error");
        let extra_field_status = extra_field_resp.status().as_u16();
        let extra_field_body = extra_field_resp.text().await.unwrap_or_default();
        println!(
            "CHECK_3A_EXTRA_FIELD_STATUS={} BODY={}",
            extra_field_status,
            extra_field_body.chars().take(240).collect::<String>()
        );

        // (3b) Nonexistent conversation_id on POST /v1/chat/send -> 404
        let missing_res = chat_send_message(
            "test missing conv".to_string(),
            Some("conv_does_not_exist_99999999".to_string()),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("404 test request error");
        println!(
            "CHECK_3B_MISSING_CONV_STATUS={} OK={} ERR={:?}",
            missing_res.status, missing_res.ok, missing_res.error
        );

        // Cleanup: always delete the temporary test conversation
        let delete_res = delete_conversation(conv.id.clone(), None).await;
        println!(
            "CLEANUP_DELETE_CONV_ID={} RESULT={:?}",
            conv.id, delete_res
        );

        assert_eq!(create_status, 200, "expected 200 from POST /v1/conversations");
        assert_eq!(
            before_cid, after_create_cid,
            "active panel conversation_id shifted after POST /v1/conversations!"
        );
        assert!(send_res.ok, "POST /v1/chat/send failed: {:?}", send_res.error);
        assert_eq!(
            before_cid, after_send_cid,
            "active panel conversation_id shifted after POST /v1/chat/send!"
        );
        assert!(!leaked, "desktop message leaked into active panel conversation!");
        assert_eq!(sse_report.status, 200, "expected HTTP 200 from /stream");
        assert!(
            sse_report.closed_by_eof,
            "SSE stream did not close itself after done"
        );
        assert!(
            done_content.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
            "missing non-empty data.content in done event"
        );
        assert!(live_done, "/live polling did not reach done=true");
        assert!(
            !live_cursors_seen.is_empty(),
            "/live polling returned no valid <ms>-<seq> string cursors"
        );
        assert_eq!(
            repeated_nonempty_deltas, 0,
            "/live polling repeated identical multi-char delta instead of advancing cursor"
        );
        assert!(
            !live_accumulated.is_empty() || !live_final_text.is_empty(),
            "/live polling returned empty response content"
        );
        assert_eq!(
            extra_field_status, 422,
            "expected HTTP 422 for extra field on POST /v1/conversations"
        );
        assert_eq!(
            missing_res.status, 404,
            "expected HTTP 404 for nonexistent conversation_id on POST /v1/chat/send"
        );
        assert!(
            matches!(delete_res, Ok(true)),
            "failed to delete temporary test conversation"
        );
    }

    fn crc32_ieee(data: &[u8]) -> u32 {
        let mut crc: u32 = 0xFFFF_FFFF;
        for &b in data {
            crc ^= b as u32;
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        !crc
    }

    fn adler32(data: &[u8]) -> u32 {
        let mut s1: u32 = 1;
        let mut s2: u32 = 0;
        for &b in data {
            s1 = (s1 + b as u32) % 65521;
            s2 = (s2 + s1) % 65521;
        }
        (s2 << 16) | s1
    }

    fn png_chunk(chunk_type: &[u8; 4], payload: &[u8], out: &mut Vec<u8>) {
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        out.extend_from_slice(chunk_type);
        out.extend_from_slice(payload);
        let mut crc_input = Vec::with_capacity(4 + payload.len());
        crc_input.extend_from_slice(chunk_type);
        crc_input.extend_from_slice(payload);
        out.extend_from_slice(&crc32_ieee(&crc_input).to_be_bytes());
    }

    fn make_two_color_png(width: u32, height: u32) -> Vec<u8> {
        let mut raw = Vec::with_capacity((height as usize) * (1 + (width as usize) * 3));
        for y in 0..height {
            raw.push(0); // filter type 0 (None)
            let (r, g, b) = if y < height / 2 { (255u8, 0u8, 0u8) } else { (0u8, 0u8, 255u8) };
            for _ in 0..width {
                raw.push(r);
                raw.push(g);
                raw.push(b);
            }
        }
        // Zlib wrapper with uncompressed DEFLATE stored block (fits in <= 65535 bytes)
        assert!(raw.len() <= 65535);
        let mut zlib = Vec::with_capacity(raw.len() + 11);
        zlib.push(0x78);
        zlib.push(0x01);
        zlib.push(0x01); // BFINAL=1, BTYPE=00 (no compression)
        let len = raw.len() as u16;
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(&raw);
        zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

        let mut png = Vec::new();
        png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
        let mut ihdr = Vec::with_capacity(13);
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.push(8); // bit depth
        ihdr.push(2); // color type 2 = Truecolor RGB
        ihdr.push(0);
        ihdr.push(0);
        ihdr.push(0);
        png_chunk(b"IHDR", &ihdr, &mut png);
        png_chunk(b"IDAT", &zlib, &mut png);
        png_chunk(b"IEND", &[], &mut png);
        png
    }

    #[test]
    fn test_file_reader_payload_and_response_parsing() {
        let req = build_file_reader_receive_payload(
            "imp_u_123",
            "notes.txt",
            "text/plain",
            12,
            "aGVsbG8=",
        );
        assert_eq!(req.get("user_id").and_then(|v| v.as_str()), Some("imp_u_123"));
        assert_eq!(req.get("function").and_then(|v| v.as_str()), Some("receive_files"));
        let files = req
            .get("params")
            .and_then(|p| p.get("files"))
            .and_then(|f| f.as_array())
            .expect("params.files array");
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].get("name").and_then(|v| v.as_str()), Some("notes.txt"));

        let ok_res = parse_file_reader_receive_response(
            200,
            &json!({
                "status": "success",
                "data": {
                    "items": [{ "file_id": "file_abc", "name": "notes.txt", "mime_type": "text/plain", "size": 12 }],
                    "rejected": []
                }
            }),
            "notes.txt",
            Some("text/plain"),
            Some(12),
        );
        assert!(ok_res.ok);
        assert!(!ok_res.payment_required);
        assert_eq!(ok_res.items.len(), 1);
        assert_eq!(ok_res.items[0].file_id, "file_abc");

        let res_402 = parse_file_reader_receive_response(
            402,
            &json!({ "detail": "Subscription required" }),
            "notes.txt",
            Some("text/plain"),
            Some(12),
        );
        assert!(!res_402.ok);
        assert!(res_402.payment_required);
        assert_eq!(res_402.status, 402);

        let rej_res = parse_file_reader_receive_response(
            200,
            &json!({
                "status": "success",
                "data": {
                    "items": [],
                    "rejected": [{ "name": "bad.exe", "reason": "Blocked extension" }]
                }
            }),
            "bad.exe",
            Some("application/octet-stream"),
            Some(4),
        );
        assert!(!rej_res.ok);
        assert_eq!(rej_res.error.as_deref(), Some("Blocked extension"));

        let send_with_att = build_desktop_chat_send_payload(
            "Check attachment",
            Some("conv_1"),
            None,
            Some(json!([{ "file_id": "file_abc", "name": "notes.txt" }])),
        );
        assert_eq!(
            send_with_att
                .get("attachments")
                .and_then(|a| a.as_array())
                .map(|a| a.len()),
            Some(1)
        );
    }

    /// Live integration check for #7 file upload & chat attachments against production gateway:
    /// (1) Uploads a real text file via POST /v1/extensions/file-reader/call (receive_files);
    /// (2) Uploads a real 32x32 red/blue PNG image via POST /v1/extensions/file-reader/call (receive_files);
    /// (3) Sends POST /v1/chat/send with attachments=[{file_id, name}, ...] and streams /stream;
    /// (4) Verifies assistant response references the content of the text file and image;
    /// Cleanup: deletes the temporary test conversation afterwards.
    /// Run via: cargo test --manifest-path src-tauri/Cargo.toml --lib live_desktop_file_upload_smoke_check -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn live_desktop_file_upload_smoke_check() {
        let txt_content = b"WEBBEE_DESKTOP_TOKEN=BEE-7492-DELTA\nProject: Webbee Desktop Attachment Smoke Check\n";
        let txt_b64 = b64_encode(txt_content);
        let txt_upload = chat_upload_file(
            "desktop-smoke-note.txt".to_string(),
            Some("text/plain".to_string()),
            txt_content.len() as u64,
            txt_b64,
            None,
        )
        .await
        .expect("chat_upload_file for text failed");
        println!("UPLOAD_TXT_RES={:?}", txt_upload);

        let png_bytes = make_two_color_png(32, 32);
        let png_b64 = b64_encode(&png_bytes);
        let png_upload = chat_upload_file(
            "desktop-smoke-colors.png".to_string(),
            Some("image/png".to_string()),
            png_bytes.len() as u64,
            png_b64,
            None,
        )
        .await
        .expect("chat_upload_file for png failed");
        println!("UPLOAD_PNG_RES={:?}", png_upload);

        assert!(
            txt_upload.ok && !txt_upload.items.is_empty(),
            "text upload failed: {:?}",
            txt_upload
        );
        assert!(
            png_upload.ok && !png_upload.items.is_empty(),
            "png upload failed: {:?}",
            png_upload
        );

        let conv = create_conversation(
            "Desktop #7 File Upload Smoke Check".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/conversations failed");
        println!("CREATED_CONV_ID={}", conv.id);

        let attachments = json!([
            {
                "file_id": txt_upload.items[0].file_id,
                "name": txt_upload.items[0].name,
            },
            {
                "file_id": png_upload.items[0].file_id,
                "name": png_upload.items[0].name,
            }
        ]);

        let send_res = chat_send_message(
            "Read both attached files carefully. Reply with the exact WEBBEE_DESKTOP_TOKEN from desktop-smoke-note.txt and name the two colors visible in desktop-smoke-colors.png.".to_string(),
            Some(conv.id.clone()),
            None,
            Some(attachments),
            None,
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/chat/send with attachments failed");
        println!("SEND_RES={:?}", send_res);

        let gw = resolve_gateway_url(None).await;

        let sse_res = if let Some(asst_id) = send_res.assistant_message_id.clone() {
            tokio::time::timeout(
                Duration::from_secs(120),
                consume_chat_turn_sse(&gw, &asst_id, Some("0-0"), |_| {}),
            )
            .await
            .expect("SSE stream timed out")
            .expect("SSE stream error")
        } else {
            let _ = delete_conversation(conv.id.clone(), None).await;
            panic!("missing assistant_message_id: {:?}", send_res.error);
        };

        let done_content = sse_res
            .frames
            .iter()
            .find(|f| f.event == "done")
            .and_then(|f| f.data.get("content"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        println!(
            "SSE_STATUS={} CLOSED_BY_EOF={} LAST_ID={}",
            sse_res.status, sse_res.closed_by_eof, sse_res.last_id
        );
        println!("DONE_CONTENT_BEGIN\n{}\nDONE_CONTENT_END", done_content);

        let delete_res = delete_conversation(conv.id.clone(), None).await;
        println!("CLEANUP_CONV_ID={} RESULT={:?}", conv.id, delete_res);

        assert!(send_res.ok, "POST /v1/chat/send failed: {:?}", send_res.error);
        assert_eq!(sse_res.status, 200, "expected HTTP 200 on /stream");
        assert!(sse_res.closed_by_eof, "SSE stream did not close after done");
        assert!(
            done_content.contains("BEE-7492-DELTA"),
            "assistant response did not cite WEBBEE_DESKTOP_TOKEN from uploaded text file: {}",
            done_content
        );
        let lower = done_content.to_lowercase();
        let mentions_red = lower.contains("red") || lower.contains("красн");
        let mentions_blue = lower.contains("blue") || lower.contains("син");
        assert!(
            mentions_red && mentions_blue,
            "assistant response did not identify red & blue colors in uploaded PNG: {}",
            done_content
        );
        assert!(matches!(delete_res, Ok(true)), "cleanup delete_conversation failed");
    }

    #[test]
    fn voice_reply_pref_body_uses_canonical_gateway_mode_contract() {
        let always_body = build_voice_reply_pref_body("always");
        assert_eq!(always_body["mode"], json!("always"));
        assert!(always_body.get("reply_mode").is_none(), "legacy reply_mode key must not be sent");
        assert!(always_body.get("voice").is_none(), "PUT /v1/voice/reply-pref only accepts {{ mode }}");

        let when_spoken_body = build_voice_reply_pref_body("when_spoken");
        assert_eq!(when_spoken_body["mode"], json!("when_spoken"));
        assert!(when_spoken_body.get("voice").is_none());

        let off_body = build_voice_reply_pref_body("  OFF ");
        assert_eq!(off_body["mode"], json!("off"));
        assert!(off_body.get("reply_mode").is_none());

        let on_explicit = build_voice_reply_pref_body("on");
        assert_eq!(on_explicit["mode"], json!("on"));

        let fallback_body = build_voice_reply_pref_body("unknown");
        assert_eq!(fallback_body["mode"], json!("on"));
    }

    #[test]
    fn resolve_channel_b_event_name_parses_unnamed_terminal_events_frames() {
        for kind in [
            "text_delta",
            "thinking_delta",
            "step",
            "tool_use",
            "tool_result",
            "turn_done",
            "done",
            "guide",
            "status",
            "error",
            "user",
            "access_revoked",
            "session_revoked",
            "stream_revoked",
        ] {
            let payload = json!({ "type": kind, "delta": "hi" });
            assert_eq!(resolve_channel_b_event_name(None, &payload), kind);
            assert_eq!(resolve_channel_b_event_name(Some("message"), &payload), kind);
            assert_eq!(resolve_channel_b_event_name(Some("  "), &payload), kind);
        }
        let explicit = json!({ "type": "text_delta" });
        assert_eq!(
            resolve_channel_b_event_name(Some("user_message"), &explicit),
            "user_message"
        );
        assert_eq!(
            resolve_channel_b_event_name(None, &json!({ "text": "plain" })),
            "message"
        );
    }
