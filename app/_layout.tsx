import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { installGlobalErrorHandler, logger, setLogSink } from '@/lib/logger';
import { createFileLogSink } from '@/lib/logPersist';
import { ErrorBoundary } from '@/ui/components/ErrorBoundary';

export default function RootLayout() {
  useEffect(() => {
    setLogSink(createFileLogSink());
    installGlobalErrorHandler();
    logger.info('app', '应用启动');
  }, []);

  return (
    <ErrorBoundary>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerTitleAlign: 'center',
          headerShadowVisible: false,
          contentStyle: { backgroundColor: '#faf8f5' },
        }}
      >
        <Stack.Screen name="index" options={{ title: '书架' }} />
      </Stack>
    </ErrorBoundary>
  );
}