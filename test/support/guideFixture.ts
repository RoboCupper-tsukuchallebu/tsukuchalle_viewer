/** lightnav の説明の文書（docs/guide/lightnav-guide.md）に似せた、試験用の Markdown。表の形は「パラメータ名 | 既定値 | X13 の値 | 意味 | 走行中に変更」。 */
export const sampleGuideMarkdown = `# lightnav の使い方

走行の調整の項目を説明します。**走る前に**読んでください。

## 走行の調整

### obstacle_monitor

障害物の判定のノードです。

| パラメータ | 既定値 | X13 の値 | 意味 | 走行中に変更 |
|---|---|---|---|---|
| \`inflation_radius_m\` | 0.30 | 0.50 | 障害物の周りに足す余白（m）。**大きい**ほど離れて避ける | 大きくする方向だけ |
| \`blind_radius_m\` | 0.50 | 0.60 | 死角の半径 | 大きくする方向だけ |

### controller_node

| パラメータ | 既定値 | X13 の値 | 意味 | 走行中に変更 |
|---|---|---|---|---|
| \`v_max\` | 0.6 | 0.4 | 経路をたどる最大の速さ | はい |

## 手順

1. ロボットを起動する
2. 地図を選ぶ

- 項目 A
- 項目 B

\`\`\`
ros2 param get /controller_node v_max
\`\`\`
`;
