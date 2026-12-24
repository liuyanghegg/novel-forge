import Constants from 'expo-constants';
import { Stack, useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

export default function AboutScreen() {
  const router = useRouter();
  const version =
    (Constants.expoConfig?.version as string | undefined) ?? '1.0.0';
  const build = Constants.expoConfig?.android?.versionCode;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: '关于' }} />
      <Text style={styles.name}>小说工坊</Text>
      <Text style={styles.meta}>
        版本 {version}
        {build ? `（${build}）` : ''} · 本地优先
      </Text>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>隐私</Text>
        <Text style={styles.body}>
          作品与对话只存在本机；API Key 在系统安全存储；只有你主动发起的生成请求会把上下文发给你自己配置的模型服务商。
        </Text>
        <Pressable onPress={() => router.push('/privacy')}>
          <Text style={styles.link}>查看完整隐私政策</Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>工程</Text>
        <Text style={styles.body}>
          本地优先的写作工作台：章纲 → 蓝图 → 正文 → 门禁 → 导出，全流程可回退；支持题材包、短篇弧线、备份与恢复。
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>开源与致谢</Text>
        <Text style={styles.body}>
          界面与交互参考了 AiCode（Kotlin/Compose）与天命（C#/WPF）的设计；依赖列表见应用包内 licences 说明。
        </Text>
      </View>

      <Text style={styles.footer}>稿子只属于你。</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#faf8f5' },
  content: { padding: 20, paddingBottom: 40 },
  name: { fontSize: 22, fontWeight: '600', color: '#2f2b26' },
  meta: { fontSize: 12, color: '#a49b8d', marginTop: 6, marginBottom: 18 },
  card: { backgroundColor: '#ffffff', borderRadius: 12, padding: 14, marginBottom: 12 },
  cardTitle: { fontSize: 14, color: '#2f2b26', marginBottom: 6 },
  body: { fontSize: 13, color: '#5c564d', lineHeight: 20 },
  link: { fontSize: 13, color: '#3d6ee0', marginTop: 8 },
  footer: { fontSize: 12, color: '#a49b8d', marginTop: 8 },
});