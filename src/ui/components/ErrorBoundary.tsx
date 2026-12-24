import { Component, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { logger } from '@/lib/logger';

type Props = { children: ReactNode };
type State = { error: Error | null };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string }): void {
    logger.error('render', '界面渲染失败', {
      message: error.message,
      stack: error.stack?.slice(0, 1200),
      componentStack: info.componentStack?.slice(0, 1200),
    });
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;

    return (
      <View style={styles.screen}>
        <Text style={styles.title}>界面出错了</Text>
        <Text style={styles.message}>{this.state.error.message}</Text>
        <Text style={styles.hint}>详细信息已写入运行日志，可在「设置 → 运行日志」查看。</Text>
        <Pressable style={styles.button} onPress={() => this.setState({ error: null })}>
          <Text style={styles.buttonText}>重试</Text>
        </Pressable>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#faf8f5',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
  },
  title: { fontSize: 17, color: '#a4462f', marginBottom: 10 },
  message: { fontSize: 13, color: '#5c564d', textAlign: 'center', lineHeight: 20 },
  hint: { fontSize: 12, color: '#8a8378', textAlign: 'center', marginTop: 12, lineHeight: 18 },
  button: {
    marginTop: 24,
    backgroundColor: '#3d3a35',
    borderRadius: 10,
    paddingHorizontal: 24,
    paddingVertical: 12,
  },
  buttonText: { color: '#faf8f5', fontSize: 14 },
});