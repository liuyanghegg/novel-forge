import { ScrollView, StyleSheet, Text, View } from 'react-native';

const SECTIONS: { title: string; body: string }[] = [
  {
    title: '我们收集什么',
    body: '小说工坊不收集任何个人身份信息，没有账号系统，也不向自建服务器上传作品内容。',
  },
  {
    title: '数据存在哪里',
    body: '作品、章节、设定、对话记录都保存在你手机本地的 SQLite 数据库里；模型 API Key 存放在系统安全存储（SecureStore）中，不写入日志、不随导出文件外发。',
  },
  {
    title: '数据会发给谁',
    body: '只有你主动触发的 AI 请求（生成正文、蓝图、对话等）会把你选择的上下文发送给你自己配置的模型服务商；除此之外应用不发起任何上传。',
  },
  {
    title: '你的控制权',
    body: '你可以随时删除作品、导出全书为 txt / Markdown / EPUB，或导出 JSON 备份自行保存；删除作品即从本机彻底移除相关数据。',
  },
  {
    title: '第三方服务',
    body: '模型服务商由你自行选择与配置，其数据处理规则以其自身隐私政策为准；应用不内置任何第三方统计或广告 SDK。',
  },
];

export default function PrivacyScreen() {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.title}>隐私政策</Text>
      <Text style={styles.updated}>最后更新：2026-11-04</Text>
      {SECTIONS.map((section) => (
        <View key={section.title} style={styles.section}>
          <Text style={styles.sectionTitle}>{section.title}</Text>
          <Text style={styles.body}>{section.body}</Text>
        </View>
      ))}
      <Text style={styles.footer}>小说工坊 · 本地优先，你的稿子只属于你。</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  content: { padding: 20, paddingBottom: 40 },
  title: { fontSize: 22, fontWeight: '600', color: '#2f2b26' },
  updated: { fontSize: 12, color: '#a49b8d', marginTop: 6, marginBottom: 18 },
  section: { marginBottom: 18 },
  sectionTitle: { fontSize: 15, color: '#2f2b26', marginBottom: 6 },
  body: { fontSize: 13, color: '#5c564d', lineHeight: 21 },
  footer: { fontSize: 12, color: '#a49b8d', marginTop: 12 },
});