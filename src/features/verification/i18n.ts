import type { ResolvedLocale } from '../../lib/ui-helpers';

export interface VerificationCopy {
  title: string;
  subtitle: string;
  previewBadge: string;
  allClear: string;
  lastUpdated: string;
  refresh: string;
  refreshing: string;
  authRequiredTitle: string;
  authRequiredMessage: string;
  kpi: {
    pendingApprovals: string;
    activeDevices: string;
    liveAgents: string;
  };
  tabs: {
    all: string;
    approvals: string;
    device: string;
    sessions: string;
    agents: string;
  };
  approvals: {
    title: string;
    subtitle: string;
    emptyTitle: string;
    emptyDesc: string;
    moneyBannerTitle: string;
    moneyBannerDesc: string;
    openPanelBtn: string;
    approvedOk: string;
    rejectedOk: string;
    panelOnlyError: string;
    alreadyResolved: string;
  };
  device: {
    title: string;
    subtitle: string;
    inputLabel: string;
    inputPlaceholder: string;
    approveBtn: string;
    approvingBtn: string;
    denyBtn: string;
    denyingBtn: string;
    helperText: string;
    invalidCode: string;
    successTitle: string;
    successDesc: string;
    deniedTitle: string;
    deniedDesc: string;
    denyUnavailable: string;
  };
  sessions: {
    title: string;
    subtitle: string;
    emptyTitle: string;
    emptyDesc: string;
    unknownDevice: string;
    currentBadge: string;
    lastActive: string;
    revokeBtn: string;
    confirmRevokeBtn: string;
    revokeOthersBtn: string;
    confirmRevokeOthersBtn: string;
    cancelBtn: string;
    revokedOk: string;
    revokedOthersOk: string;
  };
  agents: {
    title: string;
    subtitle: string;
    roomsLabel: string;
    emptyTitle: string;
    emptyDescription: string;
    stateWork: string;
    stateWait: string;
    stateFail: string;
    stateIdle: string;
    needsLabel: string;
  };
}

const EN_COPY: VerificationCopy = {
  title: 'Verification Center',
  subtitle: 'Approve sensitive agent actions, confirm new device logins, and control active Imperal sessions.',
  previewBadge: 'Preview Mode',
  allClear: 'All clear',
  lastUpdated: 'Updated',
  refresh: 'Refresh',
  refreshing: 'Refreshing…',
  authRequiredTitle: 'Sign in to Imperal',
  authRequiredMessage: 'Authenticate your account to review live confirmations, approve devices, and manage active sessions.',
  kpi: {
    pendingApprovals: 'Pending Approvals',
    activeDevices: 'Active Devices',
    liveAgents: 'Live Agents',
  },
  tabs: {
    all: 'All',
    approvals: 'Approvals',
    device: 'Device Code',
    sessions: 'Devices',
    agents: 'Agents',
  },
  approvals: {
    title: 'Action Approvals',
    subtitle: 'Explicit human gate for sensitive commands, deployments, and cloud operations.',
    emptyTitle: 'No pending approvals',
    emptyDesc: 'When Webbee or a connected agent needs your explicit sign-off, the gate card appears here.',
    moneyBannerTitle: 'Financial & billing releases stay protected on panel.imperal.io',
    moneyBannerDesc: 'Operations marked for money release require a clean human browser session on the Imperal Panel.',
    openPanelBtn: 'Open Panel',
    approvedOk: 'Action approved.',
    rejectedOk: 'Action rejected.',
    panelOnlyError: 'This operation requires a clean browser session on panel.imperal.io.',
    alreadyResolved: 'This confirmation was already resolved.',
  },
  device: {
    title: 'Approve Device Sign-In',
    subtitle: 'Enter the short code shown on your Webbee CLI, Desktop, or another device to authorize it.',
    inputLabel: 'Device verification code',
    inputPlaceholder: 'ABCD-1234',
    approveBtn: 'Approve Device',
    approvingBtn: 'Approving…',
    denyBtn: 'Deny',
    denyingBtn: 'Denying…',
    helperText: 'Only approve codes you personally initiated on a trusted machine. Deny unfamiliar requests immediately.',
    invalidCode: 'Enter a valid verification code (at least 4 characters).',
    successTitle: 'Device authorized.',
    successDesc: 'Sign-in approved for your Imperal account',
    deniedTitle: 'Device sign-in denied.',
    deniedDesc: 'The code was rejected and can no longer be used to sign in.',
    denyUnavailable: 'Remote denial is not live on this gateway yet — simply do not approve the code and it will expire automatically.',
  },
  sessions: {
    title: 'Active Sessions & Devices',
    subtitle: 'Inspect every phone, desktop, browser, and CLI currently signed in to your account.',
    emptyTitle: 'No active sessions reported',
    emptyDesc: 'Active Imperal sessions will appear here once authenticated.',
    unknownDevice: 'Imperal Device',
    currentBadge: 'This device',
    lastActive: 'Last active',
    revokeBtn: 'Revoke',
    confirmRevokeBtn: 'Confirm revoke',
    revokeOthersBtn: 'Sign out other devices',
    confirmRevokeOthersBtn: 'Confirm sign out others',
    cancelBtn: 'Cancel',
    revokedOk: 'Session revoked.',
    revokedOthersOk: 'All other sessions signed out.',
  },
  agents: {
    title: 'Live Agents & Rooms',
    subtitle: 'Real-time presence of your active Webbee sessions across Imperal rooms.',
    roomsLabel: 'rooms',
    emptyTitle: 'No active agent sessions',
    emptyDescription: 'When agents are working in your Imperal rooms, their live status appears here.',
    stateWork: 'Working',
    stateWait: 'Needs input',
    stateFail: 'Error',
    stateIdle: 'Idle',
    needsLabel: 'Waiting on',
  },
};

const RU_COPY: VerificationCopy = {
  title: 'Центр верификации',
  subtitle: 'Подтверждайте критичные действия агентов, входы новых устройств и управляйте активными сессиями Imperal.',
  previewBadge: 'Режим превью',
  allClear: 'Всё чисто',
  lastUpdated: 'Обновлено',
  refresh: 'Обновить',
  refreshing: 'Обновление…',
  authRequiredTitle: 'Войдите в Imperal',
  authRequiredMessage: 'Авторизуйтесь в аккаунте, чтобы видеть живые подтверждения, одобрять устройства и управлять сессиями.',
  kpi: {
    pendingApprovals: 'Ждут решения',
    activeDevices: 'Устройства',
    liveAgents: 'Живые агенты',
  },
  tabs: {
    all: 'Все',
    approvals: 'Подтверждения',
    device: 'Код устройства',
    sessions: 'Устройства',
    agents: 'Агенты',
  },
  approvals: {
    title: 'Подтверждения действий',
    subtitle: 'Явный контроль человека над деплоями, изменениями инфраструктуры и чувствительными командами.',
    emptyTitle: 'Нет ожидающих подтверждений',
    emptyDesc: 'Когда Webbee или агент запросит ваше одобрение, карточка появится здесь мгновенно.',
    moneyBannerTitle: 'Денежные операции защищены через panel.imperal.io',
    moneyBannerDesc: 'Карточки с финансовым списанием требуют чистую браузерную сессию человека в панели Imperal.',
    openPanelBtn: 'Открыть панель',
    approvedOk: 'Действие подтверждено.',
    rejectedOk: 'Действие отклонено.',
    panelOnlyError: 'Эта операция требует подтверждения в чистой браузерной сессии на panel.imperal.io.',
    alreadyResolved: 'Этот запрос уже был обработан ранее.',
  },
  device: {
    title: 'Подтвердить вход устройства',
    subtitle: 'Введите короткий код с Webbee CLI, Desktop или другого устройства, чтобы разрешить вход.',
    inputLabel: 'Код подтверждения устройства',
    inputPlaceholder: 'ABCD-1234',
    approveBtn: 'Одобрить устройство',
    approvingBtn: 'Подтверждаю…',
    denyBtn: 'Отклонить',
    denyingBtn: 'Отклоняю…',
    helperText: 'Одобряйте только коды, которые вы лично запросили на доверенном устройстве. Незнакомые запросы сразу отклоняйте.',
    invalidCode: 'Введите корректный код подтверждения (минимум 4 символа).',
    successTitle: 'Устройство одобрено.',
    successDesc: 'Вход в ваш аккаунт Imperal разрешён',
    deniedTitle: 'Вход устройства отклонён.',
    deniedDesc: 'Код отклонён и больше не может быть использован для входа.',
    denyUnavailable: 'Удалённое отклонение ещё не выкачено на этот шлюз — просто не одобряйте код, и он истечёт автоматически.',
  },
  sessions: {
    title: 'Активные сессии и устройства',
    subtitle: 'Контролируйте все телефоны, компьютеры, браузеры и CLI, подключённые к вашему аккаунту.',
    emptyTitle: 'Активные сессии не найдены',
    emptyDesc: 'Подключённые устройства Imperal появятся здесь после входа.',
    unknownDevice: 'Устройство Imperal',
    currentBadge: 'Это устройство',
    lastActive: 'Активность',
    revokeBtn: 'Отозвать',
    confirmRevokeBtn: 'Точно отозвать',
    revokeOthersBtn: 'Выйти с остальных',
    confirmRevokeOthersBtn: 'Точно выйти везде',
    cancelBtn: 'Отмена',
    revokedOk: 'Сессия отозвана.',
    revokedOthersOk: 'Все остальные сессии завершены.',
  },
  agents: {
    title: 'Живые агенты и комнаты',
    subtitle: 'Статус ваших активных сессий Webbee в реальном времени по комнатам Imperal.',
    roomsLabel: 'комнат',
    emptyTitle: 'Нет активных агентов',
    emptyDescription: 'Когда агенты работают в ваших комнатах Imperal, их живой статус появится здесь.',
    stateWork: 'Работает',
    stateWait: 'Ждёт ответа',
    stateFail: 'Ошибка',
    stateIdle: 'Ожидание',
    needsLabel: 'Ожидает',
  },
};

export function getVerificationCopy(locale: ResolvedLocale): VerificationCopy {
  return locale === 'ru' ? RU_COPY : EN_COPY;
}
