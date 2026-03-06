(function () {
  'use strict';

  const HEADER_VIDEO = 'Monthly Content Submissions - Video';
  const HEADER_LIVESTREAM = 'Monthly Content Submissions - Livestream';
  const FORM_HEADERS = {
    email: ['email address', 'email', '邮箱'],
    creator: ['creator', '昵称', 'nickname'],
    discord_id: ['discord id', 'discord'],
    link: ['link to performance', 'link', '表格链接', 'spreadsheet']
  };
  const URL_REGEX = /https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be|twitch\.tv)\/[^\s\)\]"]+/i;
  const DURATION_REGEX = /(?:(\d+)\s*[hH])?\s*(?:(\d+)\s*(?:[Mm]in|[mM]inutes?)?)?\s*(?:(\d+)\s*(?:[sS]ec)?)?/i;

  let accessToken = null;

  function log(msg) {
    const el = document.getElementById('log');
    el.textContent += msg + '\n';
    el.scrollTop = el.scrollHeight;
  }

  function clearLog() {
    document.getElementById('log').textContent = '';
  }

  function getSpreadsheetId(url) {
    const m = (url || '').match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (!m) throw new Error('无法从链接解析表格 ID: ' + url);
    return m[1];
  }

  function escapeSheetName(name) {
    if (/[^\w\u4e00-\u9fa5]/.test(name)) return "'" + name.replace(/'/g, "''") + "'";
    return name;
  }

  async function apiFetch(token, url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        ...options.headers
      }
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error('API 请求失败: ' + res.status + ' ' + err);
    }
    return res.json();
  }

  function findCellWithText(grid, text) {
    const t = (text || '').toLowerCase();
    for (let ri = 0; ri < grid.length; ri++) {
      for (let ci = 0; ci < grid[ri].length; ci++) {
        const cell = String(grid[ri][ci] || '').trim().toLowerCase();
        if (cell && t && cell.indexOf(t) !== -1) return [ri, ci];
      }
    }
    return null;
  }

  function cellLooksLikeUrl(cell) {
    const s = String(cell || '').trim();
    return URL_REGEX.test(s) || s.indexOf('http') === 0;
  }

  function parseNumber(val) {
    if (val === null || val === undefined || val === '') return null;
    const s = String(val).trim().replace(/,/g, '');
    const n = parseFloat(s);
    return isNaN(n) ? null : n;
  }

  function parseDurationToMinutes(val) {
    if (val === null || val === undefined || val === '') return null;
    const s = String(val).trim();
    const m = s.match(DURATION_REGEX);
    if (!m) return null;
    let total = 0;
    if (m[1]) total += parseInt(m[1], 10) * 60;
    if (m[2]) total += parseInt(m[2], 10);
    if (m[3]) total += parseInt(m[3], 10) / 60;
    return total > 0 ? total : null;
  }

  function formatMinutesAsDuration(minutes) {
    if (minutes == null || minutes < 0) return '';
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    if (h && m) return h + 'h ' + m + ' Min';
    if (h) return h + 'h 0 Min';
    return m + ' Min';
  }

  function findSectionRanges(grid) {
    const videoPos = findCellWithText(grid, HEADER_VIDEO);
    const livestreamPos = findCellWithText(grid, HEADER_LIVESTREAM);
    function sectionDataRange(startPos) {
      if (!startPos) return [null, null];
      const startRow = startPos[0] + 1;
      let endRow = grid.length;
      if (livestreamPos != null && startPos[0] < livestreamPos[0]) endRow = livestreamPos[0];
      else if (videoPos != null && startPos[0] < videoPos[0]) endRow = videoPos[0];
      return [startRow, endRow];
    }
    const videoRange = videoPos ? sectionDataRange(videoPos) : [null, null];
    const livestreamRange = livestreamPos ? sectionDataRange(livestreamPos) : [null, null];
    return { videoRange, livestreamRange };
  }

  function extractRowsFromSection(grid, startRow, endRow, contentType) {
    const out = [];
    const end = endRow == null ? grid.length : Math.min(endRow, grid.length);
    for (let ri = startRow; ri < end; ri++) {
      const row = grid[ri] || [];
      let link = null;
      for (let i = 0; i < row.length; i++) {
        if (cellLooksLikeUrl(row[i])) {
          link = String(row[i]).trim();
          break;
        }
      }
      if (!link) continue;
      const numbers = [];
      for (let i = 0; i < row.length; i++) {
        const n = parseNumber(row[i]);
        if (n != null) numbers.push(n);
      }
      if (contentType === 'video') {
        const views = numbers.length >= 1 ? numbers[0] : null;
        const likes = numbers.length >= 2 ? numbers[1] : null;
        out.push({ type: 'video', link, views, likes });
      } else {
        let durationStr = null, durationMinutes = null;
        for (let i = 0; i < row.length; i++) {
          const s = String(row[i] || '').trim();
          if (/\d+\s*[hH]\s*\d+/.test(s) || /\d+\s*[Mm]in/.test(s)) {
            durationStr = s;
            durationMinutes = parseDurationToMinutes(s);
            break;
          }
        }
        if (durationMinutes == null && numbers.length >= 1) {
          durationMinutes = numbers[0];
          durationStr = formatMinutesAsDuration(durationMinutes);
        }
        let hoursWatched = null;
        for (let i = 0; i < numbers.length; i++) {
          if (durationMinutes != null && Math.abs(numbers[i] - durationMinutes) < 0.01) continue;
          hoursWatched = numbers[i];
          break;
        }
        if (hoursWatched == null && numbers.length && durationMinutes == null) hoursWatched = numbers[0];
        out.push({
          type: 'livestream',
          link,
          duration_str: durationStr || '',
          duration_minutes: durationMinutes,
          hours_watched: hoursWatched
        });
      }
    }
    return out;
  }

  function scrapeSheetGrid(grid, sheetName, sourceUrl) {
    const { videoRange, livestreamRange } = findSectionRanges(grid);
    const [vStart, vEnd] = videoRange;
    const [lStart, lEnd] = livestreamRange;
    const videos = vStart != null ? extractRowsFromSection(grid, vStart, vEnd, 'video') : [];
    const livestreams = lStart != null ? extractRowsFromSection(grid, lStart, lEnd, 'livestream') : [];
    if (videos.length === 0 && livestreams.length === 0) return null;
    return {
      source_url: sourceUrl,
      sheet_name: sheetName,
      videos,
      livestreams
    };
  }

  function buildTargetRows(creators) {
    const PLACEHOLDER = '/';
    const out = [];
    for (const rec of creators) {
      const formRow = rec.form_row || {};
      const email = formRow.email || '';
      const creator = formRow.creator || '';
      const discordId = formRow.discord_id || '';
      const sourceUrl = formRow.link || rec.source_url || '';
      const videos = rec.videos || [];
      const livestreams = rec.livestreams || [];
      const hasVideo = videos.length > 0;
      const hasLivestream = livestreams.length > 0;
      let totalViews = hasVideo ? videos.reduce((s, v) => s + (v.views || 0), 0) : null;
      let totalStreamMin = hasLivestream ? livestreams.reduce((s, x) => s + (x.duration_minutes || 0), 0) : null;
      let totalHoursWatched = hasLivestream ? livestreams.reduce((s, x) => s + (x.hours_watched || 0), 0) : null;
      const totalStreamStr = totalStreamMin != null ? formatMinutesAsDuration(totalStreamMin) : '';
      const nRows = Math.max(videos.length, livestreams.length, 1);
      for (let i = 0; i < nRows; i++) {
        const v = videos[i] || null;
        const s = livestreams[i] || null;
        const isFirst = i === 0;
        let f0, f1, f2, iVal, k0, k1, k2, nVal, oVal;
        if (hasVideo) {
          f0 = v ? v.link : '';
          f1 = v ? v.views : '';
          f2 = v ? v.likes : '';
          iVal = isFirst ? totalViews : '';
        } else {
          f0 = f1 = f2 = PLACEHOLDER;
          iVal = isFirst ? PLACEHOLDER : '';
        }
        if (hasLivestream) {
          k0 = s ? s.link : '';
          k1 = s ? s.duration_str : '';
          k2 = s ? s.hours_watched : '';
          nVal = isFirst ? totalStreamStr : '';
          oVal = isFirst && totalHoursWatched != null ? Math.round(totalHoursWatched * 10000) / 10000 : '';
        } else {
          k0 = k1 = k2 = PLACEHOLDER;
          nVal = oVal = isFirst ? PLACEHOLDER : '';
        }
        out.push([email, creator, discordId, sourceUrl, f0, f1, f2, iVal, '', k0, k1, k2, nVal, oVal]);
      }
    }
    return out;
  }

  async function fetchFormResponses(token, formSpreadsheetId, formSheetName, rowStart, rowEnd) {
    const sheetRef = escapeSheetName(formSheetName);
    const startIdx = Math.max(1, rowStart - 1);
    const endIdx = rowEnd == null ? 1000 : Math.min(rowEnd, 1000);
    const range = sheetRef + '!A1:Z' + (endIdx + 10);
    const url = 'https://www.googleapis.com/sheets/v4/spreadsheets/' + encodeURIComponent(formSpreadsheetId) + '/values/' + encodeURIComponent(range);
    const data = await apiFetch(token, url);
    const grid = data.values || [];
    if (grid.length === 0) return [];
    const headerRow = grid[0].map(function (h) { return String(h || '').trim().toLowerCase(); });
    const col = {};
    for (const key of Object.keys(FORM_HEADERS)) {
      for (const label of FORM_HEADERS[key]) {
        for (let ci = 0; ci < headerRow.length; ci++) {
          if (headerRow[ci].indexOf(label) !== -1 || label.indexOf(headerRow[ci]) !== -1) {
            col[key] = ci;
            break;
          }
        }
        if (col[key] != null) break;
      }
    }
    if (col.link == null) throw new Error('Form 回复表里未找到「Link to Performance Spreadsheet」列');
    const dataRows = grid.slice(startIdx, endIdx + 1);
    const out = [];
    const maxCol = Math.max.apply(null, Object.values(col));
    for (const row of dataRows) {
      if (row.length <= maxCol) continue;
      let link = (row[col.link] != null ? String(row[col.link]) : '').trim();
      if (!link || link.indexOf('docs.google.com/spreadsheets') === -1) continue;
      out.push({
        email: col.email != null && row[col.email] != null ? String(row[col.email]).trim() : '',
        creator: col.creator != null && row[col.creator] != null ? String(row[col.creator]).trim() : '',
        discord_id: col.discord_id != null && row[col.discord_id] != null ? String(row[col.discord_id]).trim() : '',
        link
      });
    }
    return out;
  }

  async function getSpreadsheetSheets(token, spreadsheetId) {
    const url = 'https://www.googleapis.com/sheets/v4/spreadsheets/' + encodeURIComponent(spreadsheetId);
    const data = await apiFetch(token, url);
    return (data.sheets || []).map(function (s) {
      return (s.properties || {}).title || '';
    });
  }

  function findSheetByMonth(sheetTitles, targetMonth) {
    const t = (targetMonth || '').trim().toLowerCase();
    for (let i = 0; i < sheetTitles.length; i++) {
      if (sheetTitles[i].toLowerCase().indexOf(t) !== -1) return sheetTitles[i];
    }
    return sheetTitles[0] || null;
  }

  async function getSheetAllValues(token, spreadsheetId, sheetTitle) {
    const sheetRef = escapeSheetName(sheetTitle);
    const range = sheetRef + '!A1:Z1000';
    const url = 'https://www.googleapis.com/sheets/v4/spreadsheets/' + encodeURIComponent(spreadsheetId) + '/values/' + encodeURIComponent(range);
    const data = await apiFetch(token, url);
    return data.values || [];
  }

  async function runAggregation() {
    const clientId = document.getElementById('clientId').value.trim();
    const formUrl = document.getElementById('formUrl').value.trim();
    const formSheetName = document.getElementById('formSheetName').value.trim() || 'Form_Responses1';
    const rowStart = parseInt(document.getElementById('rowStart').value, 10) || 2;
    const rowEndRaw = document.getElementById('rowEnd').value.trim();
    const rowEnd = rowEndRaw === '' ? null : parseInt(rowEndRaw, 10);
    const targetUrl = document.getElementById('targetUrl').value.trim();
    const targetSheetName = document.getElementById('targetSheetName').value.trim() || '汇总';
    const targetMonth = document.getElementById('targetMonth').value.trim() || 'Feb 2026';

    if (!clientId) {
      log('请先填写 Google Client ID。');
      return;
    }
    if (!accessToken) {
      log('请先用 Google 登录。');
      return;
    }
    if (!formUrl) {
      log('请填写 Form 回复表链接。');
      return;
    }
    if (!targetUrl) {
      log('请填写汇总表链接。');
      return;
    }

    clearLog();
    const token = accessToken;

    try {
      const formId = getSpreadsheetId(formUrl);
      log('从 Form 回复表第 ' + rowStart + '～' + (rowEnd == null ? '末' : rowEnd) + ' 行读取...');
      const formRows = await fetchFormResponses(token, formId, formSheetName, rowStart, rowEnd);
      log('读取到 ' + formRows.length + ' 条。');

      const creators = [];
      for (const formRow of formRows) {
        const url = (formRow.link || '').trim();
        if (!url) continue;
        try {
          const sid = getSpreadsheetId(url);
          const sheetTitles = await getSpreadsheetSheets(token, sid);
          const sheetTitle = findSheetByMonth(sheetTitles, targetMonth);
          if (!sheetTitle) {
            log('  跳过（无 sheet）: ' + (formRow.creator || url));
            creators.push({ form_row: formRow, source_url: url, sheet_name: '', videos: [], livestreams: [] });
            continue;
          }
          const grid = await getSheetAllValues(token, sid, sheetTitle);
          const scraped = scrapeSheetGrid(grid, sheetTitle, url);
          if (scraped) {
            creators.push({
              form_row: formRow,
              source_url: url,
              sheet_name: scraped.sheet_name,
              videos: scraped.videos,
              livestreams: scraped.livestreams
            });
            log('  已抓取: ' + (formRow.creator || url) + ' -> Video ' + scraped.videos.length + ' 条，Livestream ' + scraped.livestreams.length + ' 条');
          } else {
            creators.push({
              form_row: formRow,
              source_url: url,
              sheet_name: sheetTitle,
              videos: [],
              livestreams: []
            });
            log('  已处理（无数据）: ' + (formRow.creator || url));
          }
        } catch (e) {
          log('  跳过（出错）: ' + (formRow.creator || url) + ' -> ' + e.message);
          creators.push({
            form_row: formRow,
            source_url: url,
            sheet_name: '',
            videos: [],
            livestreams: []
          });
        }
      }

      if (creators.length === 0) {
        log('没有抓取到任何数据。');
        return;
      }

      const dataRows = buildTargetRows(creators);
      const headers = [
        'Email/ID', 'Creator', 'Discord ID', 'Form Link',
        'YTB Video Link', 'Views', 'Likes', 'Total Views', '',
        'Twitch Link', '直播时长', 'Hours watched', '总直播时长', '总计 Hours watched'
      ];
      const tid = getSpreadsheetId(targetUrl);
      const meta = await apiFetch(token, 'https://www.googleapis.com/sheets/v4/spreadsheets/' + encodeURIComponent(tid));
      const sheets = (meta.sheets || []).map(function (s) { return (s.properties || {}).title || ''; });
      if (sheets.indexOf(targetSheetName) === -1) {
        await apiFetch(token, 'https://www.googleapis.com/sheets/v4/spreadsheets/' + encodeURIComponent(tid) + ':batchUpdate', {
          method: 'POST',
          body: JSON.stringify({ requests: [{ addSheet: { properties: { title: targetSheetName } } }] })
        });
        log('已在汇总表中创建 sheet「' + targetSheetName + '」。');
      }
      const dataStartRow = 2;
      const sheetRef = escapeSheetName(targetSheetName);
      const rangeB = sheetRef + '!B' + dataStartRow + ':O' + (dataStartRow + dataRows.length + 10);
      const clearUrl = 'https://www.googleapis.com/sheets/v4/spreadsheets/' + encodeURIComponent(tid) + '/values/' + encodeURIComponent(rangeB) + ':clear';
      await apiFetch(token, clearUrl, { method: 'POST', body: '{}' });
      const updateRange = sheetRef + '!B' + dataStartRow;
      const updateUrl = 'https://www.googleapis.com/sheets/v4/spreadsheets/' + encodeURIComponent(tid) + '/values/' + encodeURIComponent(updateRange) + '?valueInputOption=USER_ENTERED';
      const body = { values: [headers].concat(dataRows) };
      await apiFetch(token, updateUrl, { method: 'PUT', body: JSON.stringify(body) });
      log("已写入目标表 '" + targetSheetName + "'，共 " + dataRows.length + " 行（B" + dataStartRow + ":O）。");
    } catch (e) {
      log('运行出错: ' + e.message);
    }
  }

  function initTokenClient() {
    const clientId = document.getElementById('clientId').value.trim();
    if (!clientId) {
      alert('请先填写 Google Client ID');
      return;
    }
    if (typeof google === 'undefined' || !google.accounts || !google.accounts.oauth2) {
      log('Google 登录库未加载，请刷新页面重试。');
      return;
    }
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      callback: function (res) {
        if (res && res.access_token) {
          accessToken = res.access_token;
          document.getElementById('authStatus').textContent = '已登录';
          document.getElementById('btnRun').disabled = false;
          log('已登录，可以点击「运行」。');
        }
      }
    });
    client.requestAccessToken();
  }

  document.getElementById('btnSignIn').addEventListener('click', initTokenClient);
  document.getElementById('btnRun').addEventListener('click', function () {
    document.getElementById('btnRun').disabled = true;
    runAggregation().then(function () {
      document.getElementById('btnRun').disabled = false;
    }).catch(function () {
      document.getElementById('btnRun').disabled = false;
    });
  });
})();
