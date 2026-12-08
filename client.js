// client.js — settings rows and confirmation for dsh-update-checker.
// The rows sit in the Version & Updates group of Settings → General, after the
// built-in update channel and current-version rows. The update row draws nothing
// unless the desktop development channel is selected; the version picker draws
// whenever the installed desktop version is known.
// Styles use theme tokens and live inside the component, so unmounting removes them.

window.__ModuleLoader__.load({
  id: 'dsh-update-checker',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState, useSyncExternalStore } = React

    const PACKAGE = 'dsh-update-checker'
    const ENDPOINTS = [
      'status', 'check', 'setCadence', 'dismiss', 'later', 'ask', 'update',
      'alphaStatus', 'alphaCheck', 'alphaConfig', 'alphaSelect', 'alphaDownload', 'alphaAsk', 'alphaLater', 'alphaDismiss',
    ]

    function describe(error) {
      return error instanceof Error ? error.message : String(error)
    }

    function fill(text, values) {
      return String(text).replace(/\{([A-Za-z0-9_]+)\}/gu, (_match, key) => {
        const value = values?.[key]
        return value === undefined || value === null ? '' : String(value)
      })
    }

    function formatBytes(size) {
      if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return ''
      const megabytes = size / (1024 * 1024)
      return megabytes >= 100 ? `${Math.round(megabytes)} MB` : `${megabytes.toFixed(1)} MB`
    }

    function formatWhen(iso) {
      if (typeof iso !== 'string' || iso === '') return ''
      const time = Date.parse(iso)
      if (!Number.isFinite(time)) return iso
      return new Date(time).toLocaleString()
    }

    function argsCodec(pkg) {
      return () => ({
        mode: 'strict',
        typeSymbol: pkg + '/typert#EndpointArgs',
        create: () => ({
          parse(value) {
            if (value === null || typeof value !== 'object' || Array.isArray(value)) {
              throw new TypeError(pkg + ': endpoint args must be a plain object')
            }
            return value
          },
        }),
      })
    }

    function descriptorsFor(pkg, endpoints) {
      const codec = argsCodec(pkg)
      return endpoints.map((name) => ({
        id: pkg + '#' + pkg + '/' + name,
        service: pkg,
        namespace: pkg,
        method: name,
        invocation: { kind: 'direct' },
        parameters: [{ name: 'args', wire: 'args', source: 'json', codec: codec() }],
        result: { mode: 'src-json' },
      }))
    }

    function unwrapRemoteResult(result) {
      if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') return result
      if (result.ok === true && 'value' in result) return result.value
      if (result.ok === false && result.error && typeof result.error === 'object') {
        const failure = result.error
        const error = new Error(failure.message || failure.code || 'remote call failed')
        error.code = failure.code
        throw error
      }
      return result
    }

    const EN = {
      title: 'Check for updates',
      description: 'Reads the newest installer from the upstream feed, including a build still in staged rollout. Current version: {version}.',
      cadenceLabel: 'Automatic check',
      cadenceLaunch: 'Every launch',
      cadenceDaily: 'Once a day',
      cadenceOff: 'Only when asked',
      check: 'Check for updates',
      checking: 'Checking…',
      update: 'Update',
      updating: 'Preparing…',
      current: 'You already have the newest upstream build.',
      available: 'Upstream {version} is newer{size}.',
      availableStaged: 'Upstream {version} is newer{size}. Staged rollout is {percent}% and is ignored here.',
      skipped: 'Version {version} was skipped. You can still update.',
      progress: 'Downloading {percent}',
      verifying: 'Checking the download…',
      armed: 'Verified. Quit the app from the tray icon to install.',
      armedTitle: 'Quit to finish the update',
      armedBody: 'The installer matches the upstream feed. Right-click the DeepSeek Harness tray icon and choose Quit. Closing the window leaves the app running, and the install cannot replace it. After you quit, installation continues and the app reopens. If you do not quit within 30 minutes, this install is cancelled.',
      later: 'Not now',
      skip: 'Skip this version',
      ack: 'Got it',
      confirmTitle: 'Update to {version}?',
      confirmBody: 'This install is {current}. Upstream has published {version}{size}. Staged rollout does not apply to this check. The download is verified before anything is installed, and installation starts only after you quit the app.',
      confirmBodyStaged: 'This install is {current}. Upstream has published {version}{size}. The feed is staged to {percent}% of installs; this check offers it anyway. The download is verified before anything is installed, and installation starts only after you quit the app.',
      checkedAt: 'Last checked {at}',
      release: 'Published {at}',
      errorRemote: 'The update check is not available right now.',
      errorFeed: 'The upstream feed could not be read.',
      errorParse: 'The upstream feed could not be understood.',
      errorDownload: 'The installer could not be downloaded.',
      errorHash: 'The download does not match the upstream feed. It was discarded.',
      errorSignature: 'The installer signature could not be verified. It was discarded.',
      errorInstall: 'The installer could not be started.',
      errorBusy: 'That update is no longer current. Check again.',
      errorConfig: 'The setting could not be saved.',
      errorGeneric: 'The update check failed.',
      alphaTitle: 'DSH version installers',
      alphaDescription: 'Choose any published DSH installer. Versions are read from official tags and your GitHub releases. An official file wins when both carry the version; versions only on GitHub are marked unofficial.',
      alphaEnable: 'Check for new versions automatically',
      alphaChecking: 'Checking the official and GitHub installer channels…',
      alphaCurrent: 'The selected version is already installed.',
      alphaCurrentMissing: 'The installed version {version} was not found in the official channel or your GitHub releases. Its installer could not be added to the list.',
      alphaCatchUpRow: 'The official channel now offers {version}; the installed build was detected as unofficial.',
      alphaCatchUpTitle: 'Install the official {version}?',
      alphaCatchUpBody: 'The installed {current} was detected as an unofficial GitHub build. The official channel now provides {version}; replacing it with the official installer is recommended.',
      alphaInstallOfficial: 'Install official build',
      alphaAvailable: '{kind} {version} is available from {source}.',
      alphaSourceOfficial: 'the official channel',
      alphaSourceGithub: 'your GitHub releases (unofficial)',
      alphaSourceOfficialShort: 'Official',
      alphaSourceGithubShort: 'Unofficial (GitHub)',
      alphaKindStable: 'Release',
      alphaKindRc: 'RC',
      alphaKindAlpha: 'Alpha',
      alphaKindOther: 'Build',
      alphaInstalled: 'installed',
      alphaSelect: 'Installer version',
      alphaCatalogCount: '{count} versions',
      alphaInstallSelected: 'Install selected',
      alphaSourceUnknown: 'a published channel',
      alphaDisabled: 'Automatic version checks are off.',
      alphaAutoOff: 'Automatic checks are off; you can still choose a version manually.',
      alphaNoVersions: 'No downloadable installer was found.',
      alphaOlderShort: 'This version is older than the installed one.',
      alphaOlderWarning: 'This installer is older than the installed {current}; installing it will downgrade DSH.',
      alphaCheck: 'Refresh versions',
      alphaDownload: 'Download {version}',
      alphaRetry: 'Retry download',
      alphaDeleteInstaller: 'Delete the downloaded installer after install',
      alphaProxy: 'Download proxy',
      alphaProxySystem: 'System proxy',
      alphaProxyCustom: 'Custom proxy',
      alphaProxyAddress: 'Proxy address',
      alphaProxyPlaceholder: 'http://127.0.0.1:7890',
      alphaProxyHint: 'Used for update feeds, the GitHub release page, installer downloads, and git tag discovery. Supports http://, https://, socks4:// and socks5://; credentials are not stored.',
      alphaCheckedAt: 'Last checked {at}',
      alphaLatest: 'Selected installer {version}',
      alphaDownloading: 'Downloading {percent}',
      alphaVerifying: 'Verifying the installer…',
      alphaArmed: 'Verified. Quit the app from the tray to install.',
      alphaArmedTitle: 'Quit to finish the install',
      alphaArmedBody: 'The installer is verified and waiting. Right-click the DeepSeek Harness tray icon and choose Quit. Closing the window leaves the app running, so it cannot be replaced. Installation continues after you quit and the app reopens. If you do not quit within 30 minutes, this install is cancelled.',
      alphaWorkingBody: 'Keep the app open while the installer downloads. Installation starts only after you quit from the tray.',
      alphaConfirmTitle: 'Download {version}?',
      alphaConfirmBodyOfficial: 'Installed: {current}. This installer comes from the official channel; its Authenticode signature must name DeepSeek before it can run. Installation starts only after you quit the app.',
      alphaConfirmBodyGithub: 'Installed: {current}. This is an unofficial, unsigned GitHub build, so Authenticode is unavailable; the size and the SHA-256 published on the release page are checked instead. Installation starts only after you quit the app.',
      alphaConfirmBodyUnknown: 'Installed: {current}. Both channels will be checked again before downloading. Official files require a DeepSeek signature; your unsigned GitHub builds are checked by size and the published SHA-256. Installation starts only after you quit the app.',
      alphaUnsigned: 'Unsigned build from GitHub; checked against the published SHA-256 when available.',
      alphaNetwork: 'Could not reach the installer channels.',
      errorProxy: 'The download proxy is invalid, empty, or unreachable. Check Download proxy.',
      alphaGit: 'git is not available on PATH.',
      alphaUnavailable: 'This version no longer has an installer.',
      alphaError: 'The installer picker check failed.',
      alphaSkipped: 'Version {version} was skipped. You can still download it.',
    }
    const ZH = {
      title: '检查更新',
      description: '直接从上游安装源读取最新安装包，灰度发布中的版本也会提供。当前版本：{version}。',
      cadenceLabel: '自动检查',
      cadenceLaunch: '每次启动',
      cadenceDaily: '每天一次',
      cadenceOff: '仅手动',
      check: '检查更新',
      checking: '正在检查…',
      update: '更新',
      updating: '正在准备…',
      current: '已经是上游最新版本。',
      available: '上游的 {version} 更新{size}。',
      availableStaged: '上游的 {version} 更新{size}。灰度比例是 {percent}%，这里会忽略它。',
      skipped: '已跳过 {version}，仍可以更新。',
      progress: '正在下载 {percent}',
      verifying: '正在校验安装包…',
      armed: '已校验。请从托盘图标退出应用以完成安装。',
      armedTitle: '退出后完成更新',
      armedBody: '安装包已与上游安装源核对一致。请右键托盘中的 DeepSeek Harness，选择「退出」。只关窗口的话应用仍在运行，安装程序无法替换它。退出之后会继续安装并重新打开。如果 30 分钟内没有退出，这次安装会取消。',
      later: '稍后',
      skip: '跳过此版本',
      ack: '知道了',
      confirmTitle: '更新到 {version}？',
      confirmBody: '当前安装的是 {current}。上游已发布 {version}{size}。这次检查不受灰度比例影响。安装包会先校验，并且只有在你退出应用之后才会安装。',
      confirmBodyStaged: '当前安装的是 {current}。上游已发布 {version}{size}。安装源正在向 {percent}% 的安装灰度发布；这次检查仍会提供它。安装包会先校验，并且只有在你退出应用之后才会安装。',
      checkedAt: '上次检查 {at}',
      release: '发布于 {at}',
      errorRemote: '现在无法检查更新。',
      errorFeed: '读不到上游安装源。',
      errorParse: '无法识别上游安装源。',
      errorDownload: '安装包没有下载完成。',
      errorHash: '下载内容与上游安装源不一致，已丢弃。',
      errorSignature: '无法确认安装包签名，已丢弃。',
      errorInstall: '无法启动安装程序。',
      errorBusy: '这个更新已经变化，请重新检查。',
      errorConfig: '没能保存这个设置。',
      errorGeneric: '检查更新失败。',
      alphaTitle: 'DSH 版本安装包',
      alphaDescription: '从官方标签和你的 GitHub Releases 读取所有可下载的 DSH 版本。官方有安装包时优先使用官方；只有 GitHub 有时标记为「非官方」。',
      alphaEnable: '自动检查新版本',
      alphaChecking: '正在检查官方和 GitHub 安装包渠道…',
      alphaCurrent: '所选版本已经安装。',
      alphaCurrentMissing: '当前已安装的 {version} 没有在官方渠道或你的 GitHub Releases 中找到，暂时无法把它的安装包加入列表。',
      alphaCatchUpRow: '官方渠道已提供 {version}；当前安装的是非官方构建。',
      alphaCatchUpTitle: '改用官方版 {version}？',
      alphaCatchUpBody: '检测到当前安装的 {current} 是非官方 GitHub 构建。官方渠道现在已经提供 {version}，建议用官方安装包覆盖安装。',
      alphaInstallOfficial: '安装官方版',
      alphaAvailable: '发现{kind} {version}，来源：{source}。',
      alphaSourceOfficial: '官方渠道',
      alphaSourceGithub: '你的 GitHub Releases（非官方）',
      alphaSourceOfficialShort: '官方',
      alphaSourceGithubShort: '非官方（GitHub）',
      alphaKindStable: '正式版',
      alphaKindRc: 'RC',
      alphaKindAlpha: 'Alpha',
      alphaKindOther: '其他',
      alphaInstalled: '已安装',
      alphaSelect: '安装包版本',
      alphaCatalogCount: '{count} 个版本',
      alphaInstallSelected: '安装所选版本',
      alphaSourceUnknown: '已发布渠道',
      alphaDisabled: '自动版本检查未开启。',
      alphaAutoOff: '自动检查未开启，仍可手动选择版本。',
      alphaNoVersions: '没有找到可下载的安装包。',
      alphaOlderShort: '该版本低于当前已安装版本。',
      alphaOlderWarning: '所选安装包低于当前安装的 {current}，安装后会降级 DSH。',
      alphaCheck: '刷新版本列表',
      alphaDownload: '下载 {version}',
      alphaRetry: '重新下载',
      alphaDeleteInstaller: '安装完成后删除已下载的安装包',
      alphaProxy: '下载代理',
      alphaProxySystem: '系统代理',
      alphaProxyCustom: '自定义代理',
      alphaProxyAddress: '代理地址',
      alphaProxyPlaceholder: 'http://127.0.0.1:7890',
      alphaProxyHint: '用于更新源、GitHub Release 页面、安装包下载和 git 标签查询。支持 http://、https://、socks4:// 和 socks5://，不保存账号密码。',
      alphaCheckedAt: '上次检查 {at}',
      alphaLatest: '所选安装包 {version}',
      alphaDownloading: '正在下载 {percent}',
      alphaVerifying: '正在校验安装包…',
      alphaArmed: '已校验。请从托盘退出应用以安装。',
      alphaArmedTitle: '退出后完成安装',
      alphaArmedBody: '安装包已校验，正在等待。请右键托盘中的 DeepSeek Harness，选择「退出」。只关窗口的话应用仍在运行，安装程序无法替换它。退出之后会继续安装并重新打开应用。如果 30 分钟内没有退出，这次安装会取消。',
      alphaWorkingBody: '下载期间请保持应用打开。只有从托盘退出后才会开始安装。',
      alphaConfirmTitle: '下载 {version}？',
      alphaConfirmBodyOfficial: '当前安装的是 {current}。这个安装包来自官方渠道，必须带有 DeepSeek 的 Authenticode 签名才会运行。只有在你退出应用之后才会开始安装。',
      alphaConfirmBodyGithub: '当前安装的是 {current}。这是一个非官方、未签名的 GitHub 构建，无法校验 Authenticode，因此改为核对文件大小和 Release 页公布的 SHA-256。只有在你退出应用之后才会开始安装。',
      alphaConfirmBodyUnknown: '当前安装的是 {current}。下载前会重新检查两个渠道：官方包要求 DeepSeek 签名，未签名的 GitHub 构建会核对文件大小和公布的 SHA-256。只有在你退出应用之后才会开始安装。',
      alphaUnsigned: '来自 GitHub 的未签名构建；有公布值时会核对 SHA-256。',
      alphaNetwork: '连接安装包渠道失败。',
      errorProxy: '下载代理无效、为空或连接不上，请检查「下载代理」设置。',
      alphaGit: 'PATH 里找不到 git。',
      alphaUnavailable: '这个版本已经没有可下载的安装包。',
      alphaError: '安装包版本检查失败。',
      alphaSkipped: '已跳过 {version}，仍可以下载。',
    }
    const JA = {
      title: '更新を確認',
      description: '段階的な公開中のビルドも含め、上流の配布元から最新のインストーラーを読みます。現在のバージョン: {version}。',
      cadenceLabel: '自動確認',
      cadenceLaunch: '起動ごと',
      cadenceDaily: '1日1回',
      cadenceOff: '手動のみ',
      check: '更新を確認',
      checking: '確認しています…',
      update: '更新',
      updating: '準備しています…',
      current: 'すでに上流の最新ビルドです。',
      available: '上流の {version} の方が新しいです{size}。',
      availableStaged: '上流の {version} の方が新しいです{size}。段階的公開は {percent}% ですが、ここでは無視します。',
      skipped: '{version} はスキップしました。まだ更新できます。',
      progress: 'ダウンロード中 {percent}',
      verifying: 'ダウンロードを確認しています…',
      armed: '検証済みです。トレイアイコンからアプリを終了するとインストールします。',
      armedTitle: '終了して更新を完了',
      armedBody: 'インストーラーは上流の配布元と一致しています。トレイの DeepSeek Harness を右クリックして「終了」を選んでください。ウィンドウを閉じただけではアプリは動いたままなので、置き換えできません。終了後にインストールが進み、アプリが開き直します。30分以内に終了しない場合、このインストールは取り消されます。',
      later: '後で',
      skip: 'このバージョンをスキップ',
      ack: '了解',
      confirmTitle: '{version} に更新しますか？',
      confirmBody: '現在のインストールは {current} です。上流は {version}{size} を公開しています。段階的公開はこの確認には適用されません。インストール前に検証し、アプリを終了したあとでインストールが始まります。',
      confirmBodyStaged: '現在のインストールは {current} です。上流は {version}{size} を公開しています。配布元はインストールの {percent}% に段階公開中ですが、この確認では提供します。インストール前に検証し、アプリを終了したあとでインストールが始まります。',
      checkedAt: '最終確認 {at}',
      release: '公開 {at}',
      errorRemote: '現在、更新を確認できません。',
      errorFeed: '上流の配布元を読み取れませんでした。',
      errorParse: '上流の配布元を解釈できませんでした。',
      errorDownload: 'インストーラーをダウンロードできませんでした。',
      errorHash: 'ダウンロードが上流の配布元と一致しないため、破棄しました。',
      errorSignature: 'インストーラーの署名を確認できなかったため、破棄しました。',
      errorInstall: 'インストーラーを開始できませんでした。',
      errorBusy: 'その更新は最新ではありません。もう一度確認してください。',
      errorConfig: '設定を保存できませんでした。',
      errorGeneric: '更新の確認に失敗しました。',
    }
    const DE = {
      title: 'Nach Updates suchen',
      description: 'Liest das neueste Installationsprogramm direkt aus der Upstream-Quelle, auch während einer gestaffelten Veröffentlichung. Aktuelle Version: {version}.',
      cadenceLabel: 'Automatische Prüfung',
      cadenceLaunch: 'Bei jedem Start',
      cadenceDaily: 'Einmal täglich',
      cadenceOff: 'Nur auf Abruf',
      check: 'Nach Updates suchen',
      checking: 'Wird geprüft…',
      update: 'Aktualisieren',
      updating: 'Wird vorbereitet…',
      current: 'Du hast bereits den neuesten Upstream-Build.',
      available: 'Upstream-{version} ist neuer{size}.',
      availableStaged: 'Upstream-{version} ist neuer{size}. Die gestaffelte Veröffentlichung liegt bei {percent}% und wird hier ignoriert.',
      skipped: 'Version {version} wurde übersprungen. Du kannst trotzdem aktualisieren.',
      progress: 'Wird heruntergeladen {percent}',
      verifying: 'Download wird geprüft…',
      armed: 'Geprüft. Beende die App über das Infobereichssymbol, um zu installieren.',
      armedTitle: 'Beenden, um die Aktualisierung abzuschließen',
      armedBody: 'Das Installationsprogramm stimmt mit der Upstream-Quelle überein. Klicke das DeepSeek-Harness-Symbol im Infobereich mit der rechten Maustaste und wähle Beenden. Das Fenster zu schließen lässt die App weiterlaufen, sodass sie nicht ersetzt werden kann. Nach dem Beenden wird installiert und die App neu geöffnet. Ohne Beenden innerhalb von 30 Minuten wird diese Installation abgebrochen.',
      later: 'Später',
      skip: 'Diese Version überspringen',
      ack: 'Verstanden',
      confirmTitle: 'Auf {version} aktualisieren?',
      confirmBody: 'Installiert ist {current}. Upstream hat {version}{size} veröffentlicht. Die gestaffelte Veröffentlichung gilt für diese Prüfung nicht. Der Download wird vor der Installation geprüft, und die Installation beginnt erst, nachdem du die App beendet hast.',
      confirmBodyStaged: 'Installiert ist {current}. Upstream hat {version}{size} veröffentlicht. Die Quelle staffelt die Veröffentlichung auf {percent}% der Installationen; diese Prüfung bietet sie trotzdem an. Der Download wird vor der Installation geprüft, und die Installation beginnt erst, nachdem du die App beendet hast.',
      checkedAt: 'Zuletzt geprüft {at}',
      release: 'Veröffentlicht {at}',
      errorRemote: 'Die Update-Prüfung ist gerade nicht verfügbar.',
      errorFeed: 'Die Upstream-Quelle konnte nicht gelesen werden.',
      errorParse: 'Die Upstream-Quelle konnte nicht gelesen werden.',
      errorDownload: 'Das Installationsprogramm konnte nicht heruntergeladen werden.',
      errorHash: 'Der Download stimmt nicht mit der Upstream-Quelle überein und wurde verworfen.',
      errorSignature: 'Die Signatur des Installationsprogramms konnte nicht geprüft werden. Es wurde verworfen.',
      errorInstall: 'Das Installationsprogramm konnte nicht gestartet werden.',
      errorBusy: 'Dieses Update ist nicht mehr aktuell. Prüfe erneut.',
      errorConfig: 'Die Einstellung konnte nicht gespeichert werden.',
      errorGeneric: 'Die Update-Prüfung ist fehlgeschlagen.',
    }
    const ES = {
      title: 'Buscar actualizaciones',
      description: 'Lee el instalador más reciente de la fuente original, también si la versión sigue en un lanzamiento gradual. Versión actual: {version}.',
      cadenceLabel: 'Comprobación automática',
      cadenceLaunch: 'En cada inicio',
      cadenceDaily: 'Una vez al día',
      cadenceOff: 'Solo manual',
      check: 'Buscar actualizaciones',
      checking: 'Comprobando…',
      update: 'Actualizar',
      updating: 'Preparando…',
      current: 'Ya tienes la versión más reciente de la fuente original.',
      available: 'La versión {version} de la fuente original es más nueva{size}.',
      availableStaged: 'La versión {version} de la fuente original es más nueva{size}. El lanzamiento gradual es del {percent}% y aquí se ignora.',
      skipped: 'Se omitió la versión {version}. Aún puedes actualizar.',
      progress: 'Descargando {percent}',
      verifying: 'Comprobando la descarga…',
      armed: 'Verificado. Sal de la aplicación desde el icono de la bandeja para instalar.',
      armedTitle: 'Sal para terminar la actualización',
      armedBody: 'El instalador coincide con la fuente original. Haz clic derecho en el icono de DeepSeek Harness de la bandeja y elige Salir. Cerrar la ventana deja la aplicación en ejecución y no se puede sustituir. Después de salir, la instalación continúa y la aplicación se vuelve a abrir. Si no sales en 30 minutos, esta instalación se cancela.',
      later: 'Ahora no',
      skip: 'Omitir esta versión',
      ack: 'Entendido',
      confirmTitle: '¿Actualizar a {version}?',
      confirmBody: 'Esta instalación es {current}. La fuente original ha publicado {version}{size}. El lanzamiento gradual no se aplica a esta comprobación. La descarga se verifica antes de instalar, y la instalación empieza solo después de que salgas de la aplicación.',
      confirmBodyStaged: 'Esta instalación es {current}. La fuente original ha publicado {version}{size}. La fuente lo publica de forma gradual para el {percent}% de las instalaciones; esta comprobación lo ofrece igualmente. La descarga se verifica antes de instalar, y la instalación empieza solo después de que salgas de la aplicación.',
      checkedAt: 'Última comprobación {at}',
      release: 'Publicado {at}',
      errorRemote: 'La comprobación de actualizaciones no está disponible ahora.',
      errorFeed: 'No se pudo leer la fuente original.',
      errorParse: 'No se pudo interpretar la fuente original.',
      errorDownload: 'No se pudo descargar el instalador.',
      errorHash: 'La descarga no coincide con la fuente original y se descartó.',
      errorSignature: 'No se pudo verificar la firma del instalador y se descartó.',
      errorInstall: 'No se pudo iniciar el instalador.',
      errorBusy: 'Esa actualización ya no está vigente. Comprueba de nuevo.',
      errorConfig: 'No se pudo guardar el ajuste.',
      errorGeneric: 'La comprobación de actualizaciones falló.',
    }
    const FR = {
      title: 'Rechercher des mises à jour',
      description: 'Lit le dernier installateur depuis la source amont, y compris une version encore en déploiement progressif. Version actuelle : {version}.',
      cadenceLabel: 'Vérification automatique',
      cadenceLaunch: 'À chaque lancement',
      cadenceDaily: 'Une fois par jour',
      cadenceOff: 'Uniquement sur demande',
      check: 'Rechercher des mises à jour',
      checking: 'Vérification…',
      update: 'Mettre à jour',
      updating: 'Préparation…',
      current: 'Vous avez déjà la dernière version amont.',
      available: 'La version amont {version} est plus récente{size}.',
      availableStaged: 'La version amont {version} est plus récente{size}. Le déploiement progressif est de {percent} % et il est ignoré ici.',
      skipped: 'La version {version} a été ignorée. Vous pouvez encore mettre à jour.',
      progress: 'Téléchargement {percent}',
      verifying: 'Vérification du téléchargement…',
      armed: 'Vérifié. Quittez l’application depuis l’icône de la barre pour installer.',
      armedTitle: 'Quittez pour terminer la mise à jour',
      armedBody: 'L’installateur correspond à la source amont. Faites un clic droit sur l’icône DeepSeek Harness dans la barre, puis choisissez Quitter. Fermer la fenêtre laisse l’application active, qui ne peut alors pas être remplacée. Après la fermeture, l’installation continue et l’application se rouvre. Sans fermeture sous 30 minutes, cette installation est annulée.',
      later: 'Plus tard',
      skip: 'Ignorer cette version',
      ack: 'Compris',
      confirmTitle: 'Mettre à jour vers {version} ?',
      confirmBody: 'Cette installation est {current}. La source amont a publié {version}{size}. Le déploiement progressif ne s’applique pas à cette vérification. Le téléchargement est vérifié avant toute installation, qui ne commence qu’après avoir quitté l’application.',
      confirmBodyStaged: 'Cette installation est {current}. La source amont a publié {version}{size}. La source le déploie progressivement pour {percent} % des installations ; cette vérification le propose quand même. Le téléchargement est vérifié avant toute installation, qui ne commence qu’après avoir quitté l’application.',
      checkedAt: 'Dernière vérification {at}',
      release: 'Publié {at}',
      errorRemote: 'La recherche de mise à jour est indisponible pour le moment.',
      errorFeed: 'Impossible de lire la source amont.',
      errorParse: 'Impossible d’interpréter la source amont.',
      errorDownload: 'Impossible de télécharger l’installateur.',
      errorHash: 'Le téléchargement ne correspond pas à la source amont. Il a été écarté.',
      errorSignature: 'Impossible de vérifier la signature de l’installateur. Il a été écarté.',
      errorInstall: 'Impossible de lancer l’installateur.',
      errorBusy: 'Cette mise à jour n’est plus d’actualité. Vérifiez à nouveau.',
      errorConfig: 'Impossible d’enregistrer le réglage.',
      errorGeneric: 'La recherche de mise à jour a échoué.',
    }
    const PT = {
      title: 'Procurar atualizações',
      description: 'Lê o instalador mais recente da origem upstream, inclusive uma versão ainda em lançamento gradual. Versão atual: {version}.',
      cadenceLabel: 'Verificação automática',
      cadenceLaunch: 'A cada abertura',
      cadenceDaily: 'Uma vez por dia',
      cadenceOff: 'Somente manual',
      check: 'Procurar atualizações',
      checking: 'Verificando…',
      update: 'Atualizar',
      updating: 'Preparando…',
      current: 'Você já tem a versão mais recente da origem.',
      available: 'A versão {version} da origem é mais nova{size}.',
      availableStaged: 'A versão {version} da origem é mais nova{size}. O lançamento gradual está em {percent}% e é ignorado aqui.',
      skipped: 'A versão {version} foi ignorada. Você ainda pode atualizar.',
      progress: 'Baixando {percent}',
      verifying: 'Verificando o download…',
      armed: 'Verificado. Saia do aplicativo pelo ícone da bandeja para instalar.',
      armedTitle: 'Saia para concluir a atualização',
      armedBody: 'O instalador confere com a origem upstream. Clique com o botão direito no ícone do DeepSeek Harness na bandeja e escolha Sair. Fechar a janela deixa o aplicativo em execução, e ele não pode ser substituído. Depois que você sair, a instalação continua e o aplicativo reabre. Se você não sair em 30 minutos, esta instalação é cancelada.',
      later: 'Agora não',
      skip: 'Ignorar esta versão',
      ack: 'Entendi',
      confirmTitle: 'Atualizar para {version}?',
      confirmBody: 'Esta instalação é {current}. A origem publicou {version}{size}. O lançamento gradual não se aplica a esta verificação. O download é verificado antes da instalação, que só começa depois que você sair do aplicativo.',
      confirmBodyStaged: 'Esta instalação é {current}. A origem publicou {version}{size}. A origem está em lançamento gradual para {percent}% das instalações; esta verificação oferece a versão mesmo assim. O download é verificado antes da instalação, que só começa depois que você sair do aplicativo.',
      checkedAt: 'Última verificação {at}',
      release: 'Publicado {at}',
      errorRemote: 'A verificação de atualização não está disponível agora.',
      errorFeed: 'Não foi possível ler a origem upstream.',
      errorParse: 'Não foi possível interpretar a origem upstream.',
      errorDownload: 'Não foi possível baixar o instalador.',
      errorHash: 'O download não confere com a origem upstream e foi descartado.',
      errorSignature: 'Não foi possível verificar a assinatura do instalador. Ele foi descartado.',
      errorInstall: 'Não foi possível iniciar o instalador.',
      errorBusy: 'Essa atualização não está mais vigente. Verifique de novo.',
      errorConfig: 'Não foi possível salvar a configuração.',
      errorGeneric: 'A verificação de atualização falhou.',
    }
    const RU = {
      title: 'Проверить обновления',
      description: 'Читает новый установщик прямо из исходного канала, в том числе сборку в поэтапной публикации. Текущая версия: {version}.',
      cadenceLabel: 'Автоматическая проверка',
      cadenceLaunch: 'При каждом запуске',
      cadenceDaily: 'Раз в день',
      cadenceOff: 'Только вручную',
      check: 'Проверить обновления',
      checking: 'Проверка…',
      update: 'Обновить',
      updating: 'Подготовка…',
      current: 'Уже установлена последняя сборка из исходного канала.',
      available: 'Сборка {version} новее{size}.',
      availableStaged: 'Сборка {version} новее{size}. Поэтапная публикация охватывает {percent}%, здесь она не учитывается.',
      skipped: 'Версия {version} пропущена. Обновление всё ещё можно установить.',
      progress: 'Загрузка {percent}',
      verifying: 'Проверка загрузки…',
      armed: 'Проверено. Выйдите из приложения через значок в области уведомлений, чтобы установить.',
      armedTitle: 'Выйдите, чтобы завершить обновление',
      armedBody: 'Установщик совпадает с исходным каналом. Щёлкните правой кнопкой значок DeepSeek Harness в области уведомлений и выберите «Выход». Закрытие окна оставляет приложение запущенным, и заменить его нельзя. После выхода установка продолжится, и приложение откроется снова. Если не выйти в течение 30 минут, эта установка отменяется.',
      later: 'Не сейчас',
      skip: 'Пропустить эту версию',
      ack: 'Понятно',
      confirmTitle: 'Обновить до {version}?',
      confirmBody: 'Сейчас установлена {current}. В исходном канале опубликована {version}{size}. Поэтапная публикация на эту проверку не влияет. Загрузка проверяется до установки, а установка начнётся только после выхода из приложения.',
      confirmBodyStaged: 'Сейчас установлена {current}. В исходном канале опубликована {version}{size}. Канал публикует её для {percent}% установок; эта проверка предлагает её в любом случае. Загрузка проверяется до установки, а установка начнётся только после выхода из приложения.',
      checkedAt: 'Последняя проверка {at}',
      release: 'Опубликовано {at}',
      errorRemote: 'Проверка обновлений сейчас недоступна.',
      errorFeed: 'Не удалось прочитать исходный канал.',
      errorParse: 'Не удалось разобрать исходный канал.',
      errorDownload: 'Не удалось загрузить установщик.',
      errorHash: 'Загрузка не совпадает с исходным каналом и удалена.',
      errorSignature: 'Не удалось проверить подпись установщика. Он удалён.',
      errorInstall: 'Не удалось запустить установщик.',
      errorBusy: 'Это обновление уже неактуально. Проверьте снова.',
      errorConfig: 'Не удалось сохранить настройку.',
      errorGeneric: 'Проверка обновления не удалась.',
    }

    const CSS = `
.duc-row{display:flex;align-items:center;gap:8px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);}
.duc-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;padding-right:24px;}
.duc-title{font-size:14px;font-weight:400;line-height:22px;color:var(--dsw-alias-label-primary);}
.duc-description,.duc-meta{font-size:12px;font-weight:400;line-height:18px;color:var(--dsw-alias-label-tertiary);}
.duc-status{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.duc-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere;}
.duc-ok{font-size:12px;line-height:18px;color:var(--dsw-alias-state-success-primary);}
.duc-warn{font-size:12px;line-height:18px;color:var(--dsw-alias-state-warn-primary);}
.duc-controls{display:flex;align-items:center;gap:8px;flex:none;flex-wrap:wrap;justify-content:flex-end;}
.duc-select,.duc-button{height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;cursor:pointer;}
.duc-button-primary{color:var(--dsw-alias-brand-primary);font-weight:600;}
.duc-button:disabled,.duc-select:disabled{cursor:default;color:var(--dsw-alias-label-tertiary);}
@media (hover:hover){.duc-select:hover,.duc-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);}}
.duc-select:focus-visible,.duc-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:1px;}
.duc-card{position:fixed;top:72px;left:50%;transform:translateX(-50%);z-index:40;box-sizing:border-box;width:min(440px,calc(100vw - 32px));display:flex;flex-direction:column;gap:12px;padding:16px 16px 14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);pointer-events:auto;box-shadow:none;}
.duc-card-title{margin:0;font-size:14px;font-weight:600;line-height:22px;}
.duc-card-body{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);}
.duc-card-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;}
.duc-alpha{display:flex;flex-direction:column;gap:10px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);}
.duc-alpha-head{display:flex;align-items:flex-start;gap:8px;}
.duc-alpha-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;padding-right:24px;}
.duc-alpha-picker .duc-select{flex:1;min-width:180px;}
.duc-field{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.duc-label{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);flex:none;min-width:88px;}
.duc-input{flex:1;min-width:120px;height:32px;padding:0 10px;border:none;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;}
.duc-input::placeholder{color:var(--dsw-alias-label-tertiary);}
.duc-input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:1px;}
.duc-check{display:flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer;}
.duc-check input{accent-color:var(--dsw-alias-brand-primary);}
.duc-link{align-self:flex-start;padding:0;border:none;background:none;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;}
.duc-advanced{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);}
.duc-advanced .duc-select{height:32px;padding:0 10px;font-size:13px;}
@media (max-width:767px){.duc-row,.duc-alpha-head{align-items:flex-start;flex-wrap:wrap;}.duc-text,.duc-alpha-text{padding-right:0;}.duc-controls{width:100%;justify-content:flex-start;}.duc-label{min-width:0;}}
`

    return {
      inject: ['slots', 'locale', 'remote'],
      apply(ctx) {
        const disposeLocale = ctx.locale.register(PACKAGE, {
          zh: ZH, en: EN, ja: JA, de: DE, es: ES, fr: FR, pt: PT, ru: RU,
        })
        const translate = ctx.locale.bind(PACKAGE)
        const t = (key, values) => fill(translate(key, values), values)

        let snapshot = { phase: 'loading', applicable: null, latest: null, error: null, prompt: false }
        const listeners = new Set()
        const store = {
          get: () => snapshot,
          subscribe(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          set(next) {
            snapshot = next && typeof next === 'object' ? next : snapshot
            for (const listener of [...listeners]) listener()
          },
        }

        let mounting = null
        async function endpoint(name, args) {
          const remote = ctx.get('remote')
          if (!remote || typeof remote.$mount !== 'function') throw new Error(t('errorRemote'))
          if (mounting === null) {
            mounting = remote.$mount({ package: PACKAGE, descriptors: descriptorsFor(PACKAGE, ENDPOINTS) })
              .catch((error) => {
                mounting = null
                throw error
              })
          }
          await mounting
          const service = ctx.get('remote.' + PACKAGE) || remote[PACKAGE]
          if (!service || typeof service[name] !== 'function') throw new Error(t('errorRemote'))
          return unwrapRemoteResult(await service[name](args ?? {}))
        }

        async function refresh() {
          try {
            const next = await endpoint('status', {})
            if (next && typeof next === 'object') store.set(next)
          } catch (error) {
            store.set({ ...snapshot, phase: 'error', error: { code: 'remote', detail: describe(error) } })
          }
        }

        function errorText(error) {
          const code = error?.code
          const key = {
            remote: 'errorRemote', feed: 'errorFeed', parse: 'errorParse', download: 'errorDownload',
            hash: 'errorHash', signature: 'errorSignature', install: 'errorInstall', busy: 'errorBusy',
            config: 'errorConfig', proxy: 'errorProxy',
          }[code] ?? 'errorGeneric'
          return t(key)
        }

        function versionFacts(snap) {
          const latest = snap.latest ?? {}
          const size = formatBytes(latest.size)
          return {
            version: latest.version ?? '',
            current: snap.currentVersion ?? '',
            percent: latest.stagingPercentage ?? '',
            size: size === '' ? '' : ` (${size})`,
            at: formatWhen(latest.releaseDate),
          }
        }

        function UpdateRow() {
          const snap = useSyncExternalStore(store.subscribe, store.get)
          if (snap.applicable !== true) return null
          const facts = versionFacts(snap)
          const busy = snap.phase === 'checking' || snap.phase === 'downloading' || snap.phase === 'verifying'
          const newer = snap.phase === 'available' || snap.phase === 'armed' || snap.phase === 'downloading' || snap.phase === 'verifying'
          const skipped = snap.dismissedVersion && snap.latest?.version === snap.dismissedVersion
          let status = null
          let tone = 'duc-status'
          if (snap.phase === 'checking') status = t('checking')
          else if (snap.phase === 'downloading') {
            const percent = snap.progress?.percent
            status = t('progress', { percent: typeof percent === 'number' ? `${percent}%` : '…' })
          } else if (snap.phase === 'verifying') status = t('verifying')
          else if (snap.phase === 'armed') {
            status = t('armed')
            tone = 'duc-warn'
          } else if (snap.phase === 'current') {
            status = t('current')
            tone = 'duc-ok'
          } else if (snap.phase === 'available') {
            const staged = typeof snap.latest?.stagingPercentage === 'number'
            status = t(staged ? 'availableStaged' : 'available', facts)
            if (skipped) status = `${status} ${t('skipped', facts)}`
          } else if (snap.phase === 'error' && snap.error) {
            status = errorText(snap.error)
            tone = 'duc-error'
          }
          const meta = [
            snap.checkedAt ? t('checkedAt', { at: formatWhen(snap.checkedAt) }) : '',
            facts.at ? t('release', facts) : '',
          ].filter(Boolean).join(' · ')
          return h('div', { className: 'duc-row', role: 'group', 'aria-label': t('title') },
            h('style', null, CSS),
            h('div', { className: 'duc-text' },
              h('div', { className: 'duc-title' }, t('title')),
              h('div', { className: 'duc-description' }, t('description', { version: snap.currentVersion ?? '…' })),
              status ? h('div', { className: tone, role: 'status', 'aria-live': 'polite' }, status) : null,
              meta ? h('div', { className: 'duc-meta' }, meta) : null),
            h('div', { className: 'duc-controls' },
              h('select', {
                className: 'duc-select',
                'aria-label': t('cadenceLabel'),
                value: snap.cadence === 'daily' || snap.cadence === 'off' ? snap.cadence : 'launch',
                disabled: busy,
                onChange: (event) => {
                  void endpoint('setCadence', { cadence: event.target.value }).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch((error) => {
                    store.set({ ...snap, phase: 'error', error: { code: 'config', detail: describe(error) } })
                  })
                },
              },
                h('option', { value: 'launch' }, t('cadenceLaunch')),
                h('option', { value: 'daily' }, t('cadenceDaily')),
                h('option', { value: 'off' }, t('cadenceOff'))),
              h('button', {
                type: 'button', className: 'duc-button', disabled: busy,
                onClick: () => {
                  void endpoint('check', { manual: true }).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch((error) => {
                    store.set({ ...snap, phase: 'error', error: { code: 'remote', detail: describe(error) } })
                  })
                },
              }, snap.phase === 'checking' ? t('checking') : t('check')),
              newer && snap.latest?.version ? h('button', {
                type: 'button', className: 'duc-button duc-button-primary', disabled: busy || snap.phase === 'armed',
                onClick: () => {
                  void endpoint('ask', {}).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch((error) => {
                    store.set({ ...snap, phase: 'error', attention: true, error: { code: 'remote', detail: describe(error) } })
                  })
                },
              }, busy ? t('updating') : t('update')) : null))
        }

        function UpdatePrompt() {
          const snap = useSyncExternalStore(store.subscribe, store.get)
          const [armHidden, setArmHidden] = useState(false)
          const primary = useRef(null)
          const armed = snap.phase === 'armed' && armHidden !== true
          const working = snap.phase === 'downloading' || snap.phase === 'verifying'
          const failed = snap.attention === true && snap.error && !working
          const confirming = snap.applicable === true && snap.prompt === true && snap.latest?.version && !armed && !failed
          const open = snap.applicable === true && (confirming || working || armed || failed)
          useEffect(() => {
            if (snap.phase !== 'armed') setArmHidden(false)
          }, [snap.phase])
          useEffect(() => {
            if (!open) return undefined
            primary.current?.focus()
            const onKey = (event) => {
              if (event.key !== 'Escape' || working) return
              event.preventDefault()
              if (armed) setArmHidden(true)
              else if (failed) {
                void endpoint('later', {}).then((next) => {
                  if (next && typeof next === 'object') store.set(next)
                }).catch(() => {})
              } else {
                void endpoint('later', {}).then((next) => {
                  if (next && typeof next === 'object') store.set(next)
                }).catch(() => {})
              }
            }
            window.addEventListener('keydown', onKey)
            return () => window.removeEventListener('keydown', onKey)
          }, [open, armed, working, failed])
          if (!open) return null
          const facts = versionFacts(snap)
          const staged = typeof snap.latest?.stagingPercentage === 'number'
          const title = armed ? t('armedTitle') : failed ? errorText(snap.error) : working ? (snap.phase === 'verifying' ? t('verifying') : t('progress', {
            percent: typeof snap.progress?.percent === 'number' ? `${snap.progress.percent}%` : '…',
          })) : t('confirmTitle', facts)
          const body = failed ? '' : armed ? t('armedBody') : working ? t('confirmBody', facts) : t(staged ? 'confirmBodyStaged' : 'confirmBody', facts)
          const failure = !failed && snap.error ? h('p', { className: 'duc-error', role: 'alert' }, errorText(snap.error)) : null
          return h('div', { className: 'duc-card', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'duc-update-title' },
            h('style', null, CSS),
            h('h2', { className: 'duc-card-title', id: 'duc-update-title' }, title),
            body ? h('p', { className: 'duc-card-body' }, body) : null,
            failure,
            h('div', { className: 'duc-card-actions' },
              armed || failed ? h('button', {
                type: 'button', className: 'duc-button duc-button-primary', ref: primary,
                onClick: () => {
                  if (armed) setArmHidden(true)
                  else {
                    void endpoint('later', {}).then((next) => {
                      if (next && typeof next === 'object') store.set(next)
                    }).catch(() => {})
                  }
                },
              }, t('ack')) : null,
              confirming ? h('button', {
                type: 'button', className: 'duc-button',
                onClick: () => {
                  void endpoint('later', {}).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch(() => {})
                },
              }, t('later')) : null,
              confirming ? h('button', {
                type: 'button', className: 'duc-button',
                onClick: () => {
                  void endpoint('dismiss', { version: snap.latest.version }).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch(() => {})
                },
              }, t('skip')) : null,
              confirming ? h('button', {
                type: 'button', className: 'duc-button duc-button-primary', ref: primary,
                onClick: () => {
                  void endpoint('update', { version: snap.latest.version }).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch((error) => {
                    store.set({ ...snap, phase: 'error', prompt: false, attention: true, error: { code: 'remote', detail: describe(error) } })
                  })
                },
              }, t('update')) : null))
        }

        function alphaSourceShort(source) {
          return source === 'official'
            ? t('alphaSourceOfficialShort')
            : source === 'github' ? t('alphaSourceGithubShort') : t('alphaSourceUnknown')
        }

        function alphaKindLabel(kind) {
          if (kind === 'stable') return t('alphaKindStable')
          if (kind === 'rc') return t('alphaKindRc')
          if (kind === 'alpha') return t('alphaKindAlpha')
          return t('alphaKindOther')
        }

        function alphaFacts(alpha) {
          const selected = alpha?.officialCatchUp ?? alpha?.selected ?? alpha?.latest
          return {
            version: selected?.version ?? '',
            current: alpha?.currentVersion ?? '',
            source: selected?.source === 'official'
              ? t('alphaSourceOfficial')
              : selected?.source === 'github' ? t('alphaSourceGithub') : t('alphaSourceUnknown'),
            kind: alphaKindLabel(selected?.kind),
            at: formatWhen(alpha?.checkedAt),
          }
        }

        function alphaErrorText(error) {
          const key = {
            remote: 'errorRemote', feed: 'alphaNetwork', download: 'errorDownload',
            hash: 'errorHash', signature: 'errorSignature', install: 'errorInstall',
            busy: 'errorBusy', config: 'errorConfig', git: 'alphaGit',
            proxy: 'errorProxy', alpha: 'alphaError',
          }[error?.code] ?? 'alphaError'
          return t(key)
        }

        function alphaStatus(alpha) {
          if (!alpha) return null
          if (alpha.error && alpha.phase !== 'error' && alpha.phase !== 'checking'
            && alpha.phase !== 'downloading' && alpha.phase !== 'verifying' && alpha.phase !== 'armed') {
            return { text: alphaErrorText(alpha.error), tone: 'duc-error' }
          }
          switch (alpha.phase) {
            case 'checking': return { text: t('alphaChecking'), tone: 'duc-status' }
            case 'downloading': {
              const percent = typeof alpha.progress?.percent === 'number' ? `${alpha.progress.percent}%` : '…'
              return { text: t('alphaDownloading', { percent }), tone: 'duc-status' }
            }
            case 'verifying': return { text: t('alphaVerifying'), tone: 'duc-status' }
            case 'armed': return { text: t('alphaArmed'), tone: 'duc-warn' }
            case 'current': return {
              text: Array.isArray(alpha.catalog) && alpha.catalog.length > 0 ? t('alphaCurrent') : t('alphaNoVersions'),
              tone: 'duc-ok',
            }
            case 'available': {
              const facts = alphaFacts(alpha)
              const skipped = alpha.dismissedVersion === (alpha.selected ?? alpha.latest)?.version
              const text = skipped ? `${t('alphaAvailable', facts)} ${t('alphaSkipped', facts)}` : t('alphaAvailable', facts)
              return { text: alpha.older === true ? `${text} ${t('alphaOlderShort', facts)}` : text, tone: 'duc-status' }
            }
            case 'error': return { text: alpha.error ? alphaErrorText(alpha.error) : t('alphaError'), tone: 'duc-error' }
            default: return alpha.enabled === true ? null : { text: t('alphaAutoOff'), tone: 'duc-meta' }
          }
        }

        function AlphaRow() {
          const snap = useSyncExternalStore(store.subscribe, store.get)
          const alpha = snap.alpha
          if (!alpha || alpha.applicable !== true) return null
          const stableBusy = snap.phase === 'checking' || snap.phase === 'downloading' || snap.phase === 'verifying'
          const busy = stableBusy || alpha.phase === 'checking' || alpha.phase === 'downloading' || alpha.phase === 'verifying'
          const catalog = Array.isArray(alpha.catalog) ? alpha.catalog : []
          const selected = alpha.selected ?? alpha.latest
          const installable = alpha.installable === true && typeof selected?.version === 'string'
          const state = alphaStatus(alpha)
          const save = (patch) => {
            void endpoint('alphaConfig', patch).then((next) => {
              if (next && typeof next === 'object') store.set(next)
            }).catch((error) => {
              const current = store.get()
              store.set({ ...current, alpha: { ...(current.alpha ?? {}), error: { code: 'remote', detail: describe(error) } } })
            })
          }
          const meta = [
            alpha.checkedAt ? t('alphaCheckedAt', { at: formatWhen(alpha.checkedAt) }) : '',
            catalog.length > 0 ? t('alphaCatalogCount', { count: catalog.length }) : '',
            selected?.version || alpha.handoff?.version ? t('alphaLatest', { version: selected?.version || alpha.handoff?.version }) : '',
          ].filter(Boolean).join(' · ')
          return h('div', { className: 'duc-alpha', role: 'group', 'aria-label': t('alphaTitle') },
            h('style', null, CSS),
            h('div', { className: 'duc-alpha-head' },
              h('div', { className: 'duc-alpha-text' },
                h('div', { className: 'duc-title' }, t('alphaTitle')),
                h('div', { className: 'duc-description' }, t('alphaDescription')),
                state ? h('div', { className: state.tone, role: 'status', 'aria-live': 'polite' }, state.text) : null,
                alpha.missingCurrent === true
                  ? h('div', { className: 'duc-warn' }, t('alphaCurrentMissing', { version: alpha.currentVersion }))
                  : null,
                alpha.officialCatchUp
                  ? h('div', { className: 'duc-warn' }, t('alphaCatchUpRow', { version: alpha.officialCatchUp.version }))
                  : null,
                meta ? h('div', { className: 'duc-meta' }, meta) : null),
              h('div', { className: 'duc-controls' },
                h('label', { className: 'duc-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: alpha.enabled === true,
                    disabled: busy,
                    onChange: (event) => save({ enabled: event.target.checked }),
                  }),
                  t('alphaEnable')),
                h('button', {
                  type: 'button', className: 'duc-button', disabled: busy,
                  onClick: () => {
                    void endpoint('alphaCheck', { manual: true }).then((next) => {
                      if (next && typeof next === 'object') store.set(next)
                    }).catch((error) => {
                      const current = store.get()
                      store.set({ ...current, alpha: { ...(current.alpha ?? {}), phase: 'error', error: { code: 'remote', detail: describe(error) } } })
                    })
                  },
                }, alpha.phase === 'checking' ? t('alphaChecking') : t('alphaCheck')),
                installable ? h('button', {
                  type: 'button', className: 'duc-button duc-button-primary', disabled: busy,
                  onClick: () => {
                    void endpoint('alphaAsk', { version: selected.version }).then((next) => {
                      if (next && typeof next === 'object') store.set(next)
                    }).catch(() => {})
                  },
                }, alpha.phase === 'error' ? t('alphaRetry') : t('alphaInstallSelected')) : null,
                alpha.officialCatchUp ? h('button', {
                  type: 'button', className: 'duc-button', disabled: busy,
                  onClick: () => {
                    void endpoint('alphaAsk', { version: alpha.officialCatchUp.version }).then((next) => {
                      if (next && typeof next === 'object') store.set(next)
                    }).catch(() => {})
                  },
                }, t('alphaInstallOfficial')) : null)),
            h('div', { className: 'duc-field duc-alpha-picker' },
              h('span', { className: 'duc-label' }, t('alphaSelect')),
              h('select', {
                className: 'duc-select',
                'aria-label': t('alphaSelect'),
                disabled: busy || catalog.length === 0,
                value: selected?.version ?? '',
                onChange: (event) => {
                  const version = event.target.value
                  void endpoint('alphaSelect', { version }).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch((error) => {
                    const current = store.get()
                    store.set({ ...current, alpha: { ...(current.alpha ?? {}), error: { code: 'remote', detail: describe(error) } } })
                  })
                },
              },
              catalog.length === 0
                ? h('option', { value: '' }, t('alphaNoVersions'))
                : catalog.map((item) => h('option', { key: item.version, value: item.version }, [
                  item.version,
                  ' · ',
                  alphaKindLabel(item.kind),
                  ' · ',
                  alphaSourceShort(item.source),
                  item.version === alpha.currentVersion ? ` · ${t('alphaInstalled')}` : '',
                ].join(''))))),
            h('div', { className: 'duc-advanced' },
              h('label', { className: 'duc-check' },
                h('input', {
                  type: 'checkbox',
                  checked: alpha.advanced?.deleteInstaller === true,
                  disabled: busy,
                  onChange: (event) => save({ deleteInstaller: event.target.checked }),
                }),
                t('alphaDeleteInstaller')),
              h('div', { className: 'duc-field' },
                h('span', { className: 'duc-label' }, t('alphaProxy')),
                h('select', {
                  className: 'duc-select',
                  'aria-label': t('alphaProxy'),
                  disabled: busy,
                  value: alpha.advanced?.proxyMode === 'custom' ? 'custom' : 'system',
                  onChange: (event) => save({ proxyMode: event.target.value }),
                },
                h('option', { value: 'system' }, t('alphaProxySystem')),
                h('option', { value: 'custom' }, t('alphaProxyCustom')))),
              alpha.advanced?.proxyMode === 'custom'
                ? h('div', { className: 'duc-field' },
                  h('span', { className: 'duc-label' }, t('alphaProxyAddress')),
                  h('input', {
                    key: `proxy-${alpha.advanced?.proxyUrl ?? ''}`,
                    className: 'duc-input',
                    type: 'text',
                    spellCheck: false,
                    defaultValue: alpha.advanced?.proxyUrl ?? '',
                    placeholder: t('alphaProxyPlaceholder'),
                    'aria-label': t('alphaProxyAddress'),
                    disabled: busy,
                    onBlur: (event) => {
                      const value = event.target.value
                      if (value.trim() !== (alpha.advanced?.proxyUrl ?? '')) save({ proxyUrl: value })
                    },
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        event.currentTarget.blur()
                      }
                    },
                  }))
                : null,
              h('div', { className: 'duc-meta' }, t('alphaProxyHint'))))
        }

        function AlphaPrompt() {
          const snap = useSyncExternalStore(store.subscribe, store.get)
          const alpha = snap.alpha
          const catchUp = alpha?.officialCatchUp ?? null
          const target = catchUp ?? alpha?.selected ?? alpha?.latest
          const [armHidden, setArmHidden] = useState(false)
          const primary = useRef(null)
          const working = alpha?.phase === 'downloading' || alpha?.phase === 'verifying'
          const catchUpConfirming = alpha?.applicable === true && catchUp !== null
            && alpha.prompt === true && alpha.phase !== 'armed' && !working
            && (alpha.phase === 'current' || alpha.phase === 'available')
            && typeof target?.version === 'string'
          const confirming = alpha?.applicable === true && (catchUpConfirming
            || (alpha.prompt === true && alpha.phase === 'available' && typeof target?.version === 'string'))
          const armed = alpha?.applicable === true && alpha.phase === 'armed'
            && alpha.handoff !== null && typeof alpha.handoff === 'object' && armHidden !== true
          const open = alpha?.applicable === true && (confirming || working || armed)
          useEffect(() => {
            if (alpha?.phase !== 'armed') setArmHidden(false)
          }, [alpha?.phase])
          useEffect(() => {
            if (!open) return undefined
            primary.current?.focus()
            const onKey = (event) => {
              if (event.key !== 'Escape' || working) return
              event.preventDefault()
              if (armed) {
                setArmHidden(true)
                return
              }
              void endpoint('alphaLater', {}).then((next) => {
                if (next && typeof next === 'object') store.set(next)
              }).catch(() => {})
            }
            window.addEventListener('keydown', onKey)
            return () => window.removeEventListener('keydown', onKey)
          }, [open, armed, working])
          if (!open) return null
          const facts = alphaFacts(alpha)
          const title = armed
            ? t('alphaArmedTitle')
            : working
              ? (alpha.phase === 'verifying' ? t('alphaVerifying') : t('alphaDownloading', {
                  percent: typeof alpha.progress?.percent === 'number' ? `${alpha.progress.percent}%` : '…',
                }))
              : catchUpConfirming ? t('alphaCatchUpTitle', facts) : t('alphaConfirmTitle', facts)
          const body = armed
            ? t('alphaArmedBody')
            : working
              ? t('alphaWorkingBody')
              : catchUpConfirming
                ? t('alphaCatchUpBody', facts)
                : t(target?.source === 'github'
                  ? 'alphaConfirmBodyGithub'
                  : target?.source === 'official' ? 'alphaConfirmBodyOfficial' : 'alphaConfirmBodyUnknown', facts)
          return h('div', { className: 'duc-card', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'duc-alpha-title' },
            h('style', null, CSS),
            h('h2', { className: 'duc-card-title', id: 'duc-alpha-title' }, title),
            h('p', { className: 'duc-card-body' }, body),
            confirming && alpha.older === true && !catchUpConfirming ? h('p', { className: 'duc-warn', role: 'status' }, t('alphaOlderWarning', facts)) : null,
            !working && target?.source === 'github' && !armed
              ? h('p', { className: 'duc-meta' }, t('alphaUnsigned'))
              : null,
            confirming && alpha.error ? h('p', { className: 'duc-error', role: 'alert' }, alphaErrorText(alpha.error)) : null,
            h('div', { className: 'duc-card-actions' },
              armed ? h('button', {
                type: 'button', className: 'duc-button duc-button-primary', ref: primary,
                onClick: () => setArmHidden(true),
              }, t('ack')) : null,
              confirming ? h('button', {
                type: 'button', className: 'duc-button',
                onClick: () => {
                  void endpoint('alphaLater', {}).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch(() => {})
                },
              }, t('later')) : null,
              confirming ? h('button', {
                type: 'button', className: 'duc-button',
                onClick: () => {
                  void endpoint('alphaDismiss', { version: target.version, catchUp: catchUpConfirming }).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch(() => {})
                },
              }, t('skip')) : null,
              confirming ? h('button', {
                type: 'button', className: 'duc-button duc-button-primary', ref: primary,
                onClick: () => {
                  void endpoint('alphaDownload', { version: target.version }).then((next) => {
                    if (next && typeof next === 'object') store.set(next)
                  }).catch((error) => {
                    const current = store.get()
                    store.set({ ...current, alpha: { ...(current.alpha ?? {}), phase: 'error', prompt: false, error: { code: 'remote', detail: describe(error) } } })
                  })
                },
              }, t('alphaDownload', { version: target.version })) : null))
        }

        ctx.effect(() => disposeLocale, 'dsh-update-checker: locale')
        ctx.effect(() => {
          let stopped = false
          let timer
          const tick = () => {
            void refresh().finally(() => {
              if (stopped) return
              const current = store.get()
              const phase = current.phase
              const alphaPhase = current.alpha?.phase
              const active = phase === 'downloading' || phase === 'verifying'
                || alphaPhase === 'downloading' || alphaPhase === 'verifying'
              const checking = phase === 'checking' || alphaPhase === 'checking'
              const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
              timer = setTimeout(tick, active ? 400 : checking ? 1000 : hidden ? 30_000 : 12_000)
            })
          }
          timer = setTimeout(tick, 600)
          return () => {
            stopped = true
            clearTimeout(timer)
          }
        }, 'dsh-update-checker: poll upstream status')

        ctx.effect(() => {
          const stops = [
            ctx.slots.inject('settings.general.group.updates.item', () => ctx.slots.register({
              name: 'settings.general.group.updates.item',
              id: 'upstream-update',
              order: 102,
            }, UpdateRow)),
            ctx.slots.inject('settings.general.group.updates.item', () => ctx.slots.register({
              name: 'settings.general.group.updates.item',
              id: 'alpha-update',
              order: 103,
            }, AlphaRow)),
            ctx.slots.inject('shell.overlay', () => ctx.slots.register({
              name: 'shell.overlay',
              id: 'upstream-update-prompt',
              order: 48,
            }, UpdatePrompt)),
            ctx.slots.inject('shell.overlay', () => ctx.slots.register({
              name: 'shell.overlay',
              id: 'alpha-update-prompt',
              order: 47,
            }, AlphaPrompt)),
          ]
          return () => {
            for (const stop of stops) stop?.()
          }
        }, 'dsh-update-checker: settings row and confirmation')
      },
    }
  },
})
