// Python版 sitecore/filters.py の PRESETS から機械生成（手で書き換えない）。
// 再生成: site/ で filters.PRESETS を JSON 化してこの形に整える。
export const PRESETS = [
  {
    "key": "deadline",
    "category": "学習",
    "name": "締切・提出物",
    "description": "「締切」「提出」「期限」「までに」などを含む連絡を上げる",
    "match": {
      "mode": "all",
      "keywords": [
        "締切",
        "締め切り",
        "〆切",
        "期限",
        "提出",
        "までに",
        "due"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 25
    },
    "defaultOn": true
  },
  {
    "key": "report",
    "category": "学習",
    "name": "レポート期限",
    "description": "レポート・課題の連絡を上げる（締切ブロックと重ねるとさらに上がる）",
    "match": {
      "mode": "all",
      "keywords": [
        "レポート",
        "課題",
        "report"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": true
  },
  {
    "key": "exam",
    "category": "学習",
    "name": "試験・単位認定",
    "description": "試験・小テスト・単位認定・追試の連絡を上げる",
    "match": {
      "mode": "all",
      "keywords": [
        "試験",
        "小テスト",
        "期末テスト",
        "中間テスト",
        "テスト範囲",
        "単位",
        "追試",
        "再試"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 20
    },
    "defaultOn": true
  },
  {
    "key": "class_change",
    "category": "学習",
    "name": "授業変更・休講",
    "description": "休講・振替・時間割変更など、予定が変わる連絡を上げる",
    "match": {
      "mode": "all",
      "keywords": [
        "休講",
        "授業変更",
        "振替",
        "時間割",
        "補講",
        "中止",
        "延期",
        "変更"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 25
    },
    "defaultOn": true
  },
  {
    "key": "schooling",
    "category": "学習",
    "name": "スクーリング",
    "description": "スクーリング・登校・集中授業の連絡を上げる",
    "match": {
      "mode": "all",
      "keywords": [
        "スクーリング",
        "登校",
        "集中授業",
        "キャンパス"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": true
  },
  {
    "key": "meeting",
    "category": "学校生活",
    "name": "面談・予約",
    "description": "面談・三者面談・予約・日程調整を上げる",
    "match": {
      "mode": "all",
      "keywords": [
        "面談",
        "予約",
        "日程調整",
        "個別相談",
        "アポ"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 20
    },
    "defaultOn": true
  },
  {
    "key": "procedure",
    "category": "学校生活",
    "name": "手続き・事務",
    "description": "学割・証明書・申請・学費・奨学金など事務手続きを上げる",
    "match": {
      "mode": "all",
      "keywords": [
        "学割",
        "証明書",
        "申請",
        "手続き",
        "書類",
        "学費",
        "奨学金",
        "支払"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": true
  },
  {
    "key": "urgent",
    "category": "学校生活",
    "name": "緊急・休校",
    "description": "至急・緊急・休校・警報は必ず重要にする",
    "match": {
      "mode": "all",
      "keywords": [
        "至急",
        "緊急",
        "休校",
        "警報",
        "安否",
        "災害"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "pin",
      "value": 0
    },
    "defaultOn": true
  },
  {
    "key": "teacher",
    "category": "人",
    "name": "先生からの連絡",
    "description": "送信者名に先生・担任・教務・事務局・メンターなどを含むものを上げる",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [],
      "senders": [
        "先生",
        "担任",
        "教務",
        "事務局",
        "メンター",
        "ta",
        "スタッフ",
        "職員",
        "顧問",
        "進路指導"
      ],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": true
  },
  {
    "key": "dm_priority",
    "category": "人",
    "name": "DM優先",
    "description": "DM（ダイレクトメッセージ）を上げる",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": true,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": true
  },
  {
    "key": "direct_mention",
    "category": "人",
    "name": "個人宛メンション",
    "description": "自分だけに向けたメンション（@channel などは除く）を上げる",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "direct",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": true
  },
  {
    "key": "my_name",
    "category": "人",
    "name": "自分の名前呼び",
    "description": "メンションなしでも本文に自分の呼ばれ方（設定で登録）が出たら拾う",
    "match": {
      "mode": "all",
      "keywords": [
        "@me"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 25
    },
    "defaultOn": true
  },
  {
    "key": "qa",
    "category": "人",
    "name": "質問への回答",
    "description": "自分の質問への回答・返信っぽい投稿を上げる",
    "match": {
      "mode": "all",
      "keywords": [
        "回答",
        "お答え",
        "質問の件",
        "ご質問",
        "返信しました",
        "解決"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": false
  },
  {
    "key": "broadcast_suppress",
    "category": "整理",
    "name": "全体メンション抑制",
    "description": "@channel / @here / @everyone の一斉メンションを下げる（中身が大事なら他のブロックで上がる）",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "broadcast",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "suppress",
      "value": 25
    },
    "defaultOn": true
  },
  {
    "key": "chatter",
    "category": "整理",
    "name": "雑談チャンネル抑制",
    "description": "random・雑談・times 系チャンネルを下げる",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [
        "random",
        "*雑談*",
        "*zatsudan*",
        "times-*",
        "times_*",
        "*chat*"
      ],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "suppress",
      "value": 15
    },
    "defaultOn": true
  },
  {
    "key": "mute_words",
    "category": "整理",
    "name": "ミュートワード",
    "description": "この語を含む投稿は隠す（自分で語を足す）",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "mute",
      "value": 0
    },
    "defaultOn": true
  },
  {
    "key": "night",
    "category": "整理",
    "name": "深夜通知抑制",
    "description": "23時〜7時の新着は通知を止めて朝にまとめて送る（一覧には出る）",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": {
        "start": "23:00",
        "end": "07:00"
      },
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "digest",
      "value": 0
    },
    "defaultOn": false
  },
  {
    "key": "weekend",
    "category": "整理",
    "name": "週末まとめ",
    "description": "土日の新着は通知を止めてまとめて送る（一覧には出る）",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [
        5,
        6
      ],
      "sources": []
    },
    "action": {
      "op": "digest",
      "value": 0
    },
    "defaultOn": false
  },
  {
    "key": "event",
    "category": "活動",
    "name": "行事・イベント",
    "description": "行事・イベント・説明会・参加募集を上げる",
    "match": {
      "mode": "all",
      "keywords": [
        "イベント",
        "行事",
        "文化祭",
        "説明会",
        "参加者募集",
        "申込",
        "申し込み",
        "オフ会",
        "交流会"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 10
    },
    "defaultOn": false
  },
  {
    "key": "club",
    "category": "活動",
    "name": "同好会の活動告知",
    "description": "同好会の活動日・告知を上げる（チャンネル名に「同好会」「club」を含む場合も）",
    "match": {
      "mode": "any",
      "keywords": [
        "同好会",
        "活動日",
        "活動告知",
        "定例会"
      ],
      "exclude_keywords": [],
      "channels": [
        "*同好会*",
        "club-*",
        "*-club",
        "*_club"
      ],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": false
  },
  {
    "key": "bukatsu",
    "category": "活動",
    "name": "部活動",
    "description": "部活の練習・大会・連絡を上げる（チャンネル名に「部」「bu」を含む場合も）",
    "match": {
      "mode": "any",
      "keywords": [
        "部活",
        "部活動",
        "練習",
        "大会",
        "部員"
      ],
      "exclude_keywords": [],
      "channels": [
        "部活*",
        "*部",
        "bu-*",
        "*-bu"
      ],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": false
  },
  {
    "key": "extracurricular",
    "category": "活動",
    "name": "課外活動",
    "description": "ワークショップ・コンテスト・ハッカソン・ボランティアなど",
    "match": {
      "mode": "all",
      "keywords": [
        "課外",
        "ワークショップ",
        "コンテスト",
        "ハッカソン",
        "ボランティア",
        "講演",
        "プロジェクト"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 10
    },
    "defaultOn": false
  },
  {
    "key": "game",
    "category": "活動",
    "name": "ゲーム",
    "description": "ゲーム・eスポーツの話題を上げる",
    "match": {
      "mode": "all",
      "keywords": [
        "ゲーム",
        "eスポーツ",
        "esports",
        "マイクラ",
        "minecraft",
        "大会",
        "ボドゲ",
        "ボードゲーム"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 10
    },
    "defaultOn": false
  },
  {
    "key": "career",
    "category": "進路",
    "name": "進路・大学",
    "description": "進路・大学・入試・推薦・オープンキャンパス・模試",
    "match": {
      "mode": "all",
      "keywords": [
        "進路",
        "大学",
        "入試",
        "推薦",
        "総合型",
        "オープンキャンパス",
        "模試",
        "出願",
        "志望"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": false
  },
  {
    "key": "language",
    "category": "進路",
    "name": "語学・留学",
    "description": "留学・英検・TOEIC・TOEFL・IELTS など",
    "match": {
      "mode": "all",
      "keywords": [
        "留学",
        "英検",
        "toeic",
        "toefl",
        "ielts",
        "語学",
        "海外"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 10
    },
    "defaultOn": false
  },
  {
    "key": "job",
    "category": "進路",
    "name": "バイト・インターン",
    "description": "アルバイト・インターン・職業体験",
    "match": {
      "mode": "all",
      "keywords": [
        "バイト",
        "アルバイト",
        "インターン",
        "職業体験",
        "求人"
      ],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 10
    },
    "defaultOn": false
  },
  {
    "key": "course_class",
    "category": "コース",
    "name": "自分の授業・ユニット連絡",
    "description": "セットアップで選んだコースの授業・ユニットのチャンネル（オンライン=olcp_ユニット 等 / リアル=<年度>_通学 等 / ネット=普通科_お知らせ・info_）の投稿を上げる。コースを変えると対象が切り替わる",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [
        "@course"
      ],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "joined",
      "time": null,
      "weekdays": [],
      "sources": [
        "slack"
      ]
    },
    "action": {
      "op": "boost",
      "value": 20
    },
    "defaultOn": true
  },
  {
    "key": "course_common",
    "category": "コース",
    "name": "全コース共通の連絡",
    "description": "info_ / 普通科_ / オン通_（自分の）チャンネルの投稿を上げる。どのコースでも対象",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [
        "@common"
      ],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "joined",
      "time": null,
      "weekdays": [],
      "sources": [
        "slack"
      ]
    },
    "action": {
      "op": "boost",
      "value": 10
    },
    "defaultOn": true
  },
  {
    "key": "plusone",
    "category": "コース",
    "name": "+ONE授業",
    "description": "セットアップで +ONE をオンにしたとき、<年度>plusone_ の参加中チャンネルの投稿を上げる（オフなら何にも当たらない）",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [
        "@plusone"
      ],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "joined",
      "time": null,
      "weekdays": [],
      "sources": [
        "slack"
      ]
    },
    "action": {
      "op": "boost",
      "value": 15
    },
    "defaultOn": true
  },
  {
    "key": "oshi",
    "category": "自分用",
    "name": "推しキーワード",
    "description": "自分が絶対見逃したくない語（自分で語を足す）。当たると大きく上がる",
    "match": {
      "mode": "all",
      "keywords": [],
      "exclude_keywords": [],
      "channels": [],
      "senders": [],
      "kinds": [],
      "mention": "",
      "dm": null,
      "channel_scope": "",
      "time": null,
      "weekdays": [],
      "sources": []
    },
    "action": {
      "op": "boost",
      "value": 30
    },
    "defaultOn": true
  }
];
