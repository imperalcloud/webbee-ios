import { describe, expect, it } from 'vitest';
import {
  applyChannelAConversationDelta,
  conversationMessageToRow,
  conversationRowToSummary,
  createClientMsgId,
  createDraftConversationId,
  isDraftConversationId,
  mergeMessagesCanonical,
  messageRowToConversationMessage,
  parseChannelBUserMessage,
  sortConversationsCanonical,
  summaryToConversationRow,
} from '../localStore';
import type { ConversationMessage, ConversationSummary } from '../../types';

function makeConv(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: 'conv_1',
    title: 'Initial chat',
    room_id: '',
    room_name: '',
    surface: 'ios',
    kind: 'chat',
    updated_at: '2026-12-26T00:00:00Z',
    message_count: 1,
    last_message_preview: 'hello',
    pinned: false,
    archived: false,
    project_id: null,
    owner_id: null,
    last_seq: 1,
    unread_count: 0,
    ...overrides,
  };
}

describe('Local-First SQLite & Realtime Chat Sync v1 (src/lib/localStore.ts)', () => {
  it('generates canonical client_msg_id and draft-* conversation ids', () => {
    const cmid = createClientMsgId();
    expect(cmid).toMatch(/^cmsg_[A-Za-z0-9_.:-]{6,120}$/);
    expect(cmid).toMatch(/^[A-Za-z0-9_.:-]{1,128}$/);

    const draftId = createDraftConversationId();
    expect(isDraftConversationId(draftId)).toBe(true);
    expect(isDraftConversationId('conv_abc')).toBe(false);
  });

  it('sorts conversations deterministically: draft -> pinned -> updated_at desc', () => {
    const list = sortConversationsCanonical([
      makeConv({ id: 'conv_old', updated_at: '2026-12-25T10:00:00Z' }),
      makeConv({ id: 'conv_pin', pinned: true, updated_at: '2026-12-24T10:00:00Z' }),
      makeConv({ id: 'draft-123', is_draft: true, updated_at: '2026-12-23T10:00:00Z' }),
      makeConv({ id: 'conv_new', updated_at: '2026-12-26T01:00:00Z' }),
    ]);
    expect(list.map((c) => c.id)).toEqual(['draft-123', 'conv_pin', 'conv_new', 'conv_old']);
  });

  it('applies Channel A conversation.created / updated (strict data.patch) / deleted / activated deltas in O(1)', () => {
    const created = applyChannelAConversationDelta([], 'created', {
      conversation_id: 'conv_rt_1',
      owner_id: 'imp_u_1',
      actor_id: 'imp_u_1',
      surface: 'web',
      conversation: {
        id: 'conv_rt_1',
        title: 'Created from Web',
        primary_surface: 'web',
        updated_at: '2026-12-26T01:00:00Z',
        message_count: 0,
      },
    });
    expect(created.next).toHaveLength(1);
    expect(created.next[0].title).toBe('Created from Web');
    expect(created.next[0].surface).toBe('web');

    // conversation.updated strictly applies data.patch
    const updated = applyChannelAConversationDelta(created.next, 'updated', {
      conversation_id: 'conv_rt_1',
      owner_id: 'imp_u_1',
      actor_id: 'imp_u_1',
      patch: {
        title: 'Renamed from Desktop',
        pinned: true,
        project_id: 'proj_alpha',
        updated_at: '2026-12-26T01:05:00Z',
      },
    });
    expect(updated.next[0].title).toBe('Renamed from Desktop');
    expect(updated.next[0].pinned).toBe(true);
    expect(updated.next[0].project_id).toBe('proj_alpha');
    expect(updated.next[0].updated_at).toBe('2026-12-26T01:05:00Z');

    // conversation.activated reports activatedId without mutating list
    const activated = applyChannelAConversationDelta(updated.next, 'activated', {
      conversation_id: 'conv_rt_1',
      owner_id: 'imp_u_1',
      actor_id: 'imp_u_1',
      surface: 'desktop',
    });
    expect(activated.activatedId).toBe('conv_rt_1');
    expect(activated.next).toHaveLength(1);

    // conversation.deleted removes conversation and flags deletedId
    const deleted = applyChannelAConversationDelta(updated.next, 'deleted', {
      conversation_id: 'conv_rt_1',
      owner_id: 'imp_u_1',
    });
    expect(deleted.deletedId).toBe('conv_rt_1');
    expect(deleted.next).toHaveLength(0);
  });

  it('increments unread_count on message_delivered only when conversation is inactive', () => {
    const base = [makeConv({ id: 'conv_a', unread_count: 0, message_count: 2, last_seq: 2 })];

    const inactiveDelivered = applyChannelAConversationDelta(
      base,
      'message_delivered',
      {
        conversation_id: 'conv_a',
        preview: 'Done!',
        seq: 3,
        updated_at: '2026-12-26T01:10:00Z',
      },
      'conv_other'
    );
    expect(inactiveDelivered.next[0].unread_count).toBe(1);
    expect(inactiveDelivered.next[0].last_seq).toBe(3);
    expect(inactiveDelivered.next[0].last_message_preview).toBe('Done!');

    const activeDelivered = applyChannelAConversationDelta(
      inactiveDelivered.next,
      'message_delivered',
      {
        conversation_id: 'conv_a',
        preview: 'Second reply',
        seq: 4,
        updated_at: '2026-12-26T01:12:00Z',
      },
      'conv_a'
    );
    expect(activeDelivered.next[0].unread_count).toBe(0);
    expect(activeDelivered.next[0].last_seq).toBe(4);
  });

  it('deduplicates optimistic bubbles by client_msg_id and server id without duplicates', () => {
    const optimistic: ConversationMessage = {
      id: 'local_u_cmsg_abc',
      role: 'user',
      content: 'Deploy check',
      created_at: '2026-12-26T01:00:00Z',
      surface: 'ios',
      client_msg_id: 'cmsg_abc',
      optimistic_state: 'pending',
    };

    const channelB = parseChannelBUserMessage({
      id: 'msg_srv_10',
      turn_id: 'turn_1',
      conversation_id: 'conv_1',
      owner_id: 'imp_u_1',
      role: 'user',
      content: 'Deploy check',
      text: 'Deploy check',
      surface: 'ios',
      sender_id: 'imp_u_1',
      ts: '2026-12-26T01:00:01Z',
      seq: 10,
      client_msg_id: 'cmsg_abc',
    });
    expect(channelB).not.toBeNull();

    const merged1 = mergeMessagesCanonical([optimistic], [channelB!]);
    expect(merged1).toHaveLength(1);
    expect(merged1[0].id).toBe('msg_srv_10');
    expect(merged1[0].seq).toBe(10);
    expect(merged1[0].client_msg_id).toBe('cmsg_abc');
    expect(merged1[0].optimistic_state).toBe('sent');

    // Subsequent Channel C catch-up with the same server id must stay deduplicated
    const merged2 = mergeMessagesCanonical(merged1, [
      {
        id: 'msg_srv_10',
        role: 'user',
        content: 'Deploy check',
        created_at: '2026-12-26T01:00:01Z',
        seq: 10,
        client_msg_id: 'cmsg_abc',
      },
      {
        id: 'msg_srv_11',
        role: 'assistant',
        content: 'All green!',
        created_at: '2026-12-26T01:00:05Z',
        seq: 11,
      },
    ]);
    expect(merged2).toHaveLength(2);
    expect(merged2.map((m) => m.id)).toEqual(['msg_srv_10', 'msg_srv_11']);
  });

  it('round-trips ConversationSummary and ConversationMessage with SQLite row shapes', () => {
    const conv = makeConv({ id: 'conv_rt', pinned: true, last_seq: 42, unread_count: 3, project_id: 'proj_1' });
    const convBack = conversationRowToSummary(summaryToConversationRow(conv));
    expect(convBack.id).toBe('conv_rt');
    expect(convBack.pinned).toBe(true);
    expect(convBack.last_seq).toBe(42);
    expect(convBack.unread_count).toBe(3);
    expect(convBack.project_id).toBe('proj_1');

    const msg: ConversationMessage = {
      id: 'msg_42',
      role: 'assistant',
      content: 'Ready',
      created_at: '2026-12-26T01:20:00Z',
      surface: 'ios',
      seq: 42,
      client_msg_id: 'cmsg_42',
      guide: ['Checking build'],
      optimistic_state: 'sent',
    };
    const msgBack = messageRowToConversationMessage(conversationMessageToRow(msg, 'conv_rt', 'imp_u_1'));
    expect(msgBack.id).toBe('msg_42');
    expect(msgBack.seq).toBe(42);
    expect(msgBack.client_msg_id).toBe('cmsg_42');
    expect(msgBack.guide).toEqual(['Checking build']);
  });

  it('Variant B: classifies Channel A account-share conversations with foreign owner_id / acting_as=member as shared_in (never own)', () => {
    const res = applyChannelAConversationDelta(
      [],
      'created',
      {
        conversation_id: 'conv_acct_shared_1',
        owner_id: 'imp_u_owner',
        actor_id: 'imp_u_owner',
        acting_as: 'member',
        conversation: {
          id: 'conv_acct_shared_1',
          owner_id: 'imp_u_owner',
          title: 'Account Shared Chat',
          primary_surface: 'web',
          updated_at: '2026-12-26T10:00:00Z',
          message_count: 1,
        },
      },
      null,
      'imp_u_me'
    );
    expect(res.next).toHaveLength(1);
    expect(res.next[0].owner_id).toBe('imp_u_owner');
    expect(res.next[0].shared).toBe(true);
    expect(res.next[0].access?.kind).toBe('shared_in');
    expect(res.next[0].access?.owner_id).toBe('imp_u_owner');

    // SQLite row round-trip with currentUserId preserves shared_in classification
    const row = summaryToConversationRow(res.next[0]);
    const hydrated = conversationRowToSummary({ ...row, access: null }, 'imp_u_me');
    expect(hydrated.shared).toBe(true);
    expect(hydrated.owner_id).toBe('imp_u_owner');
    expect(hydrated.access?.kind).toBe('shared_in');
  });
});
