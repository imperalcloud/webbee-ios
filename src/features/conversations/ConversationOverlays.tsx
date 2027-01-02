import React from 'react';
import {
  MobileShareAccessSheet,
  type MobileShareAccessTarget,
} from '../../components/MobileShareAccessSheet';
import { MobileSharedWithMeSheet } from '../../components/MobileSharedWithMeSheet';
import { MobileProjectFilesSheet } from '../../components/MobileProjectFilesSheet';
import { NewProjectDialog } from '../../components/NewProjectDialog';
import { ShareChatSheet } from './ShareChatSheet';
import { TelegramConnectModal } from './TelegramConnectModal';
import type { LiveAgentSession } from '../verification/verificationApi';
import type { ShareResult } from '../../lib/shareChat';
import type {
  ChatProject,
  ConversationMessage,
  ConversationSummary,
  SharedWithMeItem,
} from '../../types';

export interface ShareSheetState {
  open: boolean;
  title: string;
  messages: ConversationMessage[];
  loading: boolean;
}

export interface ConversationOverlaysProps {
  isRu: boolean;
  conversations: ConversationSummary[];
  projects: ChatProject[];
  realLiveAgents: LiveAgentSession[];
  sharedWithMeOpen: boolean;
  setSharedWithMeOpen: (open: boolean) => void;
  projectFilesTarget: ChatProject | null;
  setProjectFilesTarget: (project: ChatProject | null) => void;
  shareAccessTarget: MobileShareAccessTarget | null;
  setShareAccessTarget: (target: MobileShareAccessTarget | null) => void;
  shareSheetState: ShareSheetState;
  onCloseShareSheet: () => void;
  onShareSheetComplete: (res: ShareResult) => void;
  creatingProject: boolean;
  setCreatingProject: (open: boolean) => void;
  onCreateProjectByName: (name: string) => void;
  shareToast: string | null;
  telegramModalOpen: boolean;
  setTelegramModalOpen: (open: boolean) => void;
  telegramLinked: boolean;
  telegramBusy: boolean;
  telegramError: string | null;
  telegramDeepLink: string | null;
  telegramCopied: boolean;
  onConnectTelegram: () => void;
  onUnlinkTelegram: () => void;
  onCopyTelegramLink: () => void;
  setSelectedAgentId: (id: string | null) => void;
  setSelectedConv: (conv: ConversationSummary | null) => void;
  setSelectedProjectId: (id: string | null) => void;
  setDrawerOpen: (open: boolean) => void;
  setError: (err: string | null) => void;
  loadConversations: (selectId?: string) => Promise<void>;
  loadCloudShares: () => Promise<void>;
  loadProjectMemberCounts: (projects: ChatProject[]) => Promise<void>;
  onRefreshLiveAgents?: () => void;
  onSelectSidebarAgent: (agent: LiveAgentSession) => void;
  onExportConversationTranscript: () => void;
}

export const ConversationOverlays: React.FC<ConversationOverlaysProps> = ({
  isRu,
  conversations,
  projects,
  realLiveAgents,
  sharedWithMeOpen,
  setSharedWithMeOpen,
  projectFilesTarget,
  setProjectFilesTarget,
  shareAccessTarget,
  setShareAccessTarget,
  shareSheetState,
  onCloseShareSheet,
  onShareSheetComplete,
  creatingProject,
  setCreatingProject,
  onCreateProjectByName,
  shareToast,
  telegramModalOpen,
  setTelegramModalOpen,
  telegramLinked,
  telegramBusy,
  telegramError,
  telegramDeepLink,
  telegramCopied,
  onConnectTelegram,
  onUnlinkTelegram,
  onCopyTelegramLink,
  setSelectedAgentId,
  setSelectedConv,
  setSelectedProjectId,
  setDrawerOpen,
  setError,
  loadConversations,
  loadCloudShares,
  loadProjectMemberCounts,
  onRefreshLiveAgents,
  onSelectSidebarAgent,
  onExportConversationTranscript,
}) => {
  return (
    <>
      {/* Unified Shared With Me Sheet (GET /v1/shared-with-me + accept/decline/open) */}
      <MobileSharedWithMeSheet
        open={sharedWithMeOpen}
        isRu={isRu}
        onClose={() => setSharedWithMeOpen(false)}
        onChanged={() => {
          void loadCloudShares();
          void loadConversations();
          onRefreshLiveAgents?.();
        }}
        onOpenResource={(item: SharedWithMeItem) => {
          setSharedWithMeOpen(false);
          if (item.resource_type === 'conversation') {
            const existing = conversations.find((c) => c.id === item.resource_id);
            if (existing) {
              setSelectedAgentId(null);
              setSelectedConv(existing);
            } else {
              void loadConversations(item.resource_id);
            }
          } else if (item.resource_type === 'project') {
            const proj = projects.find((p) => p.id === item.resource_id);
            if (proj) {
              setSelectedProjectId(proj.id);
              setProjectFilesTarget(proj);
            } else {
              setSelectedProjectId(item.resource_id);
              setDrawerOpen(true);
            }
          } else if (item.resource_type === 'agent') {
            const ag = realLiveAgents.find(
              (a) => a.id === item.resource_id || a.conversation_id === item.resource_id
            );
            if (ag) {
              onSelectSidebarAgent(ag);
            } else {
              onRefreshLiveAgents?.();
            }
          } else if (item.resource_type === 'file') {
            void (async () => {
              try {
                const { fetchFileContent } = await import('../../lib/files');
                const dl = await fetchFileContent(item.resource_id, {
                  ownerId: item.owner_id,
                });
                if (!dl.ok || !dl.blob) {
                  setError(
                    dl.error || (isRu ? 'Не удалось открыть файл' : 'Failed to open file')
                  );
                  return;
                }
                const url = URL.createObjectURL(dl.blob);
                window.open(url, '_blank', 'noopener,noreferrer');
                setTimeout(() => URL.revokeObjectURL(url), 60_000);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            })();
          }
        }}
      />

      {/* Mobile Project Files Sheet (GET /v1/files + /v1/projects/{pid}/sources* with owner_id) */}
      <MobileProjectFilesSheet
        open={Boolean(projectFilesTarget)}
        project={projectFilesTarget}
        isRu={isRu}
        onClose={() => setProjectFilesTarget(null)}
        onShareFile={(file) => {
          setProjectFilesTarget(null);
          setShareAccessTarget({
            resourceType: 'file',
            resourceId: file.file_id,
            title: file.filename || file.name || file.file_id,
            access: file.access ?? null,
            ownerId: file.owner_id ?? projectFilesTarget?.owner_id ?? null,
            ownerLabel: file.owner_label ?? projectFilesTarget?.owner_label ?? null,
            shared: Boolean(file.access && file.access.kind !== 'own'),
          });
        }}
      />

      {/* Centralized Sharing & Access Sheet (view who has access, grant/update/revoke, create share link) */}
      <MobileShareAccessSheet
        open={Boolean(shareAccessTarget)}
        target={shareAccessTarget}
        isRu={isRu}
        liveAgents={realLiveAgents}
        onClose={() => setShareAccessTarget(null)}
        onChanged={() => {
          void loadCloudShares();
          void loadProjectMemberCounts(projects);
          void loadConversations();
        }}
        onExportTranscript={
          shareAccessTarget?.resourceType === 'conversation'
            ? () => {
                setShareAccessTarget(null);
                onExportConversationTranscript();
              }
            : undefined
        }
      />

      {/* Full-width Share Chat Transcript Export Sheet */}
      <ShareChatSheet
        open={shareSheetState.open}
        title={shareSheetState.title}
        messages={shareSheetState.messages}
        loading={shareSheetState.loading}
        isRu={isRu}
        onClose={onCloseShareSheet}
        onShared={onShareSheetComplete}
      />

      {/* Canonical New Project Dialog (1:1 with Webbee Desktop) */}
      <NewProjectDialog
        open={creatingProject}
        needsFolder={false}
        onClose={() => setCreatingProject(false)}
        onCreate={(name) => onCreateProjectByName(name)}
      />

      {/* Share Feedback Toast */}
      {shareToast && (
        <div
          data-testid="chat-share-toast"
          role="status"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-1.5 text-xs font-medium text-body imp-chat-share-toast"
        >
          {shareToast}
        </div>
      )}

      {/* Telegram Quick Connect Modal (1-to-1 with Panel /v1/connectors/telegram/*) */}
      <TelegramConnectModal
        open={telegramModalOpen}
        isRu={isRu}
        linked={telegramLinked}
        busy={telegramBusy}
        error={telegramError}
        deepLink={telegramDeepLink}
        copied={telegramCopied}
        onClose={() => setTelegramModalOpen(false)}
        onConnect={onConnectTelegram}
        onUnlink={onUnlinkTelegram}
        onCopyDeepLink={onCopyTelegramLink}
      />
    </>
  );
};
